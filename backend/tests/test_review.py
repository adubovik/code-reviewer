"""End-to-end check of review semantics on the fixture repo:  python -m tests.test_review"""
import os
import subprocess
import tempfile
from pathlib import Path

tmp = Path(tempfile.mkdtemp())
os.environ["DATA_DIR"] = str(tmp / "data")

from app import git, main, service  # noqa: E402
from tests.fixture import make  # noqa: E402

repo = make(tmp / "repo")
# a feature branch is reviewed against the trunk it was branched from: the nearest fork point, then TRUNKS order
guess = lambda: git.guess_base(str(repo), "feature", git.list_refs(str(repo)))
assert guess() == "main", guess()
subprocess.run(["git", "-C", str(repo), "branch", "dev", "feature"], check=True)  # feature has 0 commits on dev
assert guess() == "dev", guess()
subprocess.run(["git", "-C", str(repo), "branch", "-qD", "dev"], check=True)
sid = main.create_session(main.NewSession(kind="review", source=str(repo), base="main", head="feature"))["id"]
st = service.state(sid)
files = {f["path"]: f for f in st["files"]}
assert set(files) >= {"app/users.py", "app/a.py", "tests/test_users.py"}, files
assert files["tests/test_users.py"]["category"] == "test" and files["README.md"]["category"] == "docs"
cyc = {(e["from"], e["to"]) for e in st["edges"] if e["cycle"]}
assert cyc == {("app/a.py", "app/b.py"), ("app/b.py", "app/a.py")}, cyc
assert ("app/users.py", "app/api.py") in {(e["from"], e["to"]) for e in st["edges"]}

groups = {(g["kind"], g["key"]): g for g in service.quick_win_groups(sid)}
assert {("rename", "fetch_user→load_user"), ("comments", "comments"), ("imports", "imports"),
        ("whitespace", "whitespace")} <= set(groups), set(groups)
assert len({i["path"] for i in groups[("rename", "fetch_user→load_user")]["items"]}) == 3

# review a whole group -> those files become reviewed; one revision each
items = groups[("rename", "fetch_user→load_user")]["items"]
service.review_hunks(sid, [{**i, "action": "review", "hunks": [i["hunk"]]} for i in items])
st = {f["path"]: f for f in service.state(sid)["files"]}
assert st["app/users.py"]["status"] == "reviewed" and st["app/users.py"]["revs"] == 1, st["app/users.py"]

# chunk review on b.py (2 hunks): partial, then reviewed, still a single revision
d = service.file_detail(sid, "app/b.py")
hs = service.hunks(d["contents"][d["anchor_hash"]], d["contents"][d["head_hash"]])
assert len(hs) >= 2, hs
mk = lambda hk, action="review": [{"path": "app/b.py", "action": action, "anchor_hash": d["anchor_hash"],
                                    "head_hash": d["head_hash"], "hunks": [list(hk)]}]
service.review_hunks(sid, mk(hs[0]))
assert service.state(sid)["files"][[f["path"] for f in service.state(sid)["files"]].index("app/b.py")]["status"] == "partial"
# the default diff of a partly reviewed file starts at what's reviewed, so reviewed chunks aren't shown again
d2 = service.file_detail(sid, "app/b.py")
start = next(p for p in d2["points"] if p["id"] == d2["default"][0])
assert start["kind"] == "review" and start["hash"] == d2["reviewed_hash"], d2["default"]
for hk in hs[1:]:
    service.review_hunks(sid, mk(hk))
b = lambda: next(f for f in service.state(sid)["files"] if f["path"] == "app/b.py")
assert b()["status"] == "reviewed" and b()["revs"] == 1, b()
service.review_hunks(sid, mk(hs[0], "unreview"))
assert b()["status"] == "partial" and b()["revs"] == 1, b()
for hk in hs[1:]:
    service.review_hunks(sid, mk(hk, "unreview"))
assert b()["status"] == "pending" and b()["revs"] == 0, b()

# second round: a new commit touching users.py invalidates it; diff anchors at R1
service.review_files(sid, ["app/b.py"])
subprocess.run(["git", "-C", str(repo), "checkout", "-q", "feature"], check=True)
(repo / "app/users.py").write_text('def load_user(uid):\n    """Fetch a user."""\n    return {"id": uid, "v": 2}\n')
subprocess.run(["git", "-C", str(repo), "commit", "-qam", "v2"], check=True)
st = {f["path"]: f for f in service.state(sid)["files"]}
assert st["app/users.py"]["status"] == "invalidated" and st["app/users.py"]["stat"] == (1, 1), st["app/users.py"]
assert st["app/b.py"]["status"] == "reviewed"
d = service.file_detail(sid, "app/users.py")
assert d["default"][0].startswith("rev") and [p["kind"] for p in d["points"]][-1] == "commit", d["points"]
service.review_files(sid, ["app/users.py"])
assert next(f for f in service.state(sid)["files"] if f["path"] == "app/users.py")["revs"] == 2
service.unreview_files(sid, ["app/users.py"])
assert next(f for f in service.state(sid)["files"] if f["path"] == "app/users.py")["status"] == "invalidated"

# an LLM question keeps its line range and the version it was asked on
main.add_comment(sid, main.CommentIn(path="app/b.py", line=2, end_line=4, ref="abc123", body="why?", visibility="llm"))
q = next(c for c in main.comments(sid) if c["visibility"] == "llm")
assert (q["line"], q["end_line"], q["ref"]) == (2, 4, "abc123"), q

# a pure deletion the client placed one line off still finds the server's hunk; a far one doesn't
assert service.match_hunks([[5, 7, 4, 4]], [(5, 7, 3, 3)]) == [(5, 7, 3, 3)]
assert service.match_hunks([[5, 7, 9, 9]], [(5, 7, 3, 3)]) == []

# undo = restore the snapshot taken before the action (chunk by chunk, not the whole round)
d = service.file_detail(sid, "app/a.py")
mk_a = lambda hk: [{"path": "app/a.py", "action": "review", "anchor_hash": d["anchor_hash"], "head_hash": d["head_hash"], "hunks": [list(hk)]}]
a = lambda: next(f for f in service.state(sid)["files"] if f["path"] == "app/a.py")
hs = service.hunks(d["contents"][d["anchor_hash"]], d["contents"][d["head_hash"]])
before = service.snapshot(sid, ["app/a.py"])
assert before == [{"path": "app/a.py", "hash": None}], before
service.review_files(sid, ["app/a.py"])
assert a()["status"] == "reviewed"
service.restore_files(sid, before)
assert a()["status"] == "pending" and a()["revs"] == 0, a()
if len(hs) >= 2:
    service.review_hunks(sid, mk_a(hs[0]))
    mid = service.snapshot(sid, ["app/a.py"])
    service.review_hunks(sid, mk_a(hs[1]))
    service.restore_files(sid, mid)
    assert a()["status"] == "partial", a()
# merging an updated origin/main into the head while the local main is stale: upstream files stay out of the review
g = lambda *a: subprocess.run(["git", "-C", str(repo), *a], check=True, capture_output=True)
g("checkout", "-qb", "up", "main")
(repo / "app/upstream.py").write_text("x = 1\n")
g("add", "-A")
g("commit", "-qm", "upstream")
g("update-ref", "refs/remotes/origin/main", "up")
g("checkout", "-q", "feature")
g("branch", "-qD", "up")
g("merge", "-q", "--no-edit", "origin/main")
paths = {f["path"] for f in service.state(sid)["files"]}
assert "app/upstream.py" not in paths and "app/users.py" in paths, paths
for base in ("origin/main", main_sha := git.rev_parse(str(repo), "main")):
    s2 = main.create_session(main.NewSession(kind="review", source=str(repo), base=base, head="feature"))["id"]
    assert ("app/upstream.py" in {f["path"] for f in service.state(s2)["files"]}) == (base == main_sha), base
print("ok")
