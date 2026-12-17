"""Session state: files, review status, dependency graph, timelines.

Per file we track three contents:
  anchor   - last *completed* review from an earlier round (or the base); the diff is anchor -> head
  reviewed - what the reviewer has signed off on so far (anchor + reviewed chunks)
  head     - the current file in the PR branch
A hunk of anchor -> head is "reviewed" when no hunk of reviewed -> head overlaps it.
There is at most one revision per (file, head content): all review actions of a round update it in place.
"""
import difflib
from dataclasses import dataclass, field

from . import git
from .db import db, now
from .diffing import h, hunks, lines, quick_wins, stat, take_hunks
from .langs import category, plugin_for

_deps_cache: dict[tuple[str, str], set[str]] = {}  # (head commit, path) -> deps


@dataclass
class Rev:
    id: int
    content: str
    complete: bool
    head_hash: str
    time: float


@dataclass
class FileState:
    path: str
    old_path: str
    change: str                 # A M D R (reading mode: A)
    base: str | None            # None = binary/oversized
    head: str | None
    revs: list[Rev] = field(default_factory=list)

    @property
    def binary(self) -> bool:
        return self.base is None or self.head is None

    @property
    def cur(self) -> Rev | None:
        """This round's revision (made against the current head content)."""
        if self.revs and self.head is not None and self.revs[-1].head_hash == h(self.head):
            return self.revs[-1]
        return None

    @property
    def prev(self) -> Rev | None:
        """Last completed revision of an earlier round."""
        cur = self.cur
        return next((r for r in reversed(self.revs) if r.complete and r is not cur), None)

    @property
    def anchor(self) -> str | None:
        return self.prev.content if self.prev else self.base

    @property
    def reviewed(self) -> str | None:
        return self.revs[-1].content if self.revs else self.base

    @property
    def status(self) -> str:
        if self.binary:
            return "reviewed" if self.cur and self.cur.complete else ("invalidated" if self.prev else "pending")
        if self.reviewed == self.head:
            return "reviewed"
        if self.reviewed != self.anchor:
            return "partial"
        return "invalidated" if self.prev else "pending"

    def pending_ranges(self) -> list[tuple[int, int]]:
        """Head-line ranges [ms, me) still unreviewed."""
        return [(ms, me) for _, _, ms, me in hunks(self.reviewed or "", self.head or "")]


@dataclass
class Ctx:
    s: dict
    head: str
    base: str | None            # merge-base commit (review) / None (reading)
    files: dict[str, FileState] = field(default_factory=dict)


def overlaps(a: tuple[int, int], b: tuple[int, int]) -> bool:
    lo, hi = max(a[0], b[0]), min(a[1], b[1])
    return lo < hi or ((a[0] == a[1] or b[0] == b[1]) and lo <= hi)


def get_session(sid: int) -> dict:
    with db() as c:
        row = c.execute("SELECT * FROM session WHERE id=?", (sid,)).fetchone()
    if not row:
        raise git.GitError(f"Session {sid} not found")
    return dict(row)


def resolve(s: dict) -> tuple[str, str | None]:
    repo = s["repo_path"]
    try:
        head = git.rev_parse(repo, s["head_ref"])
    except git.GitError:
        raise git.GitError(f"No branch `{s['head_ref']}` in this repo")
    if s["kind"] == "read":
        return head, None
    try:
        git.rev_parse(repo, s["base_ref"])
    except git.GitError:
        raise git.GitError(f"No branch `{s['base_ref']}` in this repo")
    return head, git.merge_base(repo, s["base_ref"], head)


def load(sid: int, only: set[str] | None = None) -> Ctx:
    """The session's files with their contents and revisions; `only` = just these paths (review actions touch a few
    files, so they shouldn't read every blob of the PR)."""
    s = get_session(sid)
    head, base = resolve(s)
    ctx = Ctx(s, head, base)
    repo = s["repo_path"]
    if base:
        entries = git.changed_files(repo, base, head)
        if only is not None:
            entries = [e for e in entries if e[2] in only]
        specs = [f"{base}:{o}" for _, o, _ in entries] + [f"{head}:{n}" for _, _, n in entries]
        shas = git.blob_shas_at(repo, specs)
        texts = git.read_blobs(repo, [v for v in shas.values() if v])
        for st, old, new in entries:
            b, hd = shas.get(f"{base}:{old}"), shas.get(f"{head}:{new}")
            ctx.files[new] = FileState(new, old, st, texts.get(b) if b else "", texts.get(hd) if hd else "")
    else:
        tree = git.ls_tree(repo, head)
        if only is not None:
            tree = {p: tree[p] for p in only if p in tree}
        texts = git.read_blobs(repo, list(tree.values()))
        for p, sha in tree.items():
            ctx.files[p] = FileState(p, p, "A", "", texts.get(sha))

    with db() as c:
        rows = c.execute("SELECT r.id, r.path, r.complete, r.head_hash, r.updated_at, b.content FROM rev r "
                         "JOIN blob b ON b.hash=r.content_hash WHERE r.session_id=? ORDER BY r.id", (sid,)).fetchall()
    for r in rows:
        if f := ctx.files.get(r["path"]):
            f.revs.append(Rev(r["id"], r["content"], bool(r["complete"]), r["head_hash"], r["updated_at"]))
    return ctx


def graph_edges(ctx: Ctx) -> list[dict]:
    repo, head = ctx.s["repo_path"], ctx.head
    nodes = ctx.files
    by_plugin: dict[str, list[FileState]] = {}
    for f in nodes.values():
        if (p := plugin_for(f.path)) and f.head:
            by_plugin.setdefault(p.name, []).append(f)
    if not by_plugin:
        return []
    all_paths = list(git.ls_tree(repo, head))
    edges = []
    for files in by_plugin.values():
        plugin = plugin_for(files[0].path)
        assert plugin
        index = None
        for f in files:
            key = (head, f.path)
            if key not in _deps_cache:
                index = index or plugin.build_index(all_paths)
                _deps_cache[key] = plugin.dependencies(f.path, f.head or "", index)
            edges += [(d, f.path) for d in sorted(_deps_cache[key]) if d in nodes]
    cyc = cyclic_edges(edges)
    return [{"from": a, "to": b, "cycle": (a, b) in cyc} for a, b in sorted(set(edges))]


def cyclic_edges(edges: list[tuple[str, str]]) -> set[tuple[str, str]]:
    """Edges inside a strongly connected component (iterative Kosaraju)."""
    adj: dict[str, list[str]] = {}
    radj: dict[str, list[str]] = {}
    for a, b in edges:
        adj.setdefault(a, []).append(b)
        radj.setdefault(b, []).append(a)
    order, seen = [], set()
    for start in list(adj):
        if start in seen:
            continue
        seen.add(start)
        stack = [(start, iter(adj.get(start, [])))]
        while stack:
            node, it = stack[-1]
            nxt = next((n for n in it if n not in seen), None)
            if nxt is None:
                order.append(node)
                stack.pop()
            else:
                seen.add(nxt)
                stack.append((nxt, iter(adj.get(nxt, []))))
    comp: dict[str, int] = {}
    for root in reversed(order):
        if root in comp:
            continue
        cid = comp[root] = len(order) + len(comp)  # any unique id
        todo = [root]
        while todo:
            n = todo.pop()
            for m in radj.get(n, []):
                if m not in comp:
                    comp[m] = cid
                    todo.append(m)
    return {(a, b) for a, b in edges if comp.get(a) == comp.get(b) and a in comp}


def state(sid: int) -> dict:
    ctx = load(sid)
    files = []
    for f in sorted(ctx.files.values(), key=lambda f: f.path):
        p = plugin_for(f.path)
        files.append({
            "path": f.path, "old_path": f.old_path, "change": f.change, "status": f.status,
            "category": category(f.path), "lang": p.name if p else None, "binary": f.binary,
            "stat": stat(f.reviewed, f.head), "total": stat(f.base, f.head), "revs": len(f.revs),
            "lines": (f.head or "").count("\n"),
        })
    return {"session": public_session(ctx.s), "head": ctx.head, "base": ctx.base,
            "files": files, "edges": graph_edges(ctx)}


def public_session(s: dict) -> dict:
    return {k: s[k] for k in ("id", "kind", "source", "repo_kind", "owner", "name", "pr", "base_ref",
                              "head_ref", "title", "created_at", "opened_at", "fetched_at")}


def file_detail(sid: int, path: str) -> dict:
    ctx = load(sid, only={path})
    f = ctx.files.get(path)
    if not f:
        raise git.GitError(f"{path} is not part of this session")
    repo = ctx.s["repo_path"]
    contents: dict[str, str] = {}

    def put(text: str | None) -> str | None:
        if text is None:
            return None
        contents[k := h(text)] = text
        return k

    points = [{"id": "base", "kind": "base", "label": "Base" if ctx.base else "Empty",
               "sha": ctx.base, "time": None, "hash": put(f.base)}]
    commits = git.file_commits(repo, ctx.base, ctx.head, path)[-60:]
    if commits:
        shas = git.blob_shas_at(repo, [f"{c['sha']}:{path}" for c in commits])
        blobs = git.read_blobs(repo, [v for v in shas.values() if v])
        for c in commits:
            b = shas[f"{c['sha']}:{path}"]
            points.append({"id": c["sha"], "kind": "commit", "label": c["subject"], "sha": c["sha"],
                           "author": c["author"], "time": c["time"], "hash": put(blobs.get(b) if b else "")})
    head_hash = put(f.head)
    if not commits or points[-1]["hash"] != head_hash:
        points.append({"id": "head", "kind": "head", "label": "Head", "sha": ctx.head, "time": None, "hash": head_hash})
    # a review sits just before the version it was made against (it is a state between that version and the previous one)
    timeline = points
    rank = {p["hash"]: i for i, p in enumerate(timeline)}
    revs = [{"id": f"rev{r.id}", "kind": "review", "label": f"R{i}", "complete": r.complete, "time": r.time,
             "hash": put(r.content), "rank": rank.get(r.head_hash, 1) - 0.5} for i, r in enumerate(f.revs, 1)]
    head_id = timeline[-1]["id"]
    points = sorted([{**p, "rank": i} for i, p in enumerate(timeline)] + revs, key=lambda p: p["rank"])
    prev, cur = f.prev, f.cur
    # by default the diff starts where the reviewer left off: chunks reviewed this round are not shown again
    start = f"rev{cur.id}" if cur and not cur.complete else f"rev{prev.id}" if prev else "base"
    p = plugin_for(path)
    return {"path": path, "status": f.status, "lang": p.name if p else None, "binary": f.binary,
            "points": points, "contents": contents,
            "default": [start, head_id],
            "anchor_hash": put(f.anchor), "reviewed_hash": put(f.reviewed), "head_hash": head_hash,
            "base_hash": put(f.base), "pending": f.pending_ranges(), "has_revs": bool(f.revs),
            "chunks": len(hunks(f.anchor or "", f.head or ""))}


# ---------- review actions ----------

def _save(c, sid: int, f: FileState, content: str) -> None:
    """Record `content` as this round's reviewed state of the file (one revision per head content)."""
    assert f.head is not None
    cur = f.cur
    if content == f.anchor and cur:  # everything un-reviewed again
        c.execute("DELETE FROM rev WHERE id=?", (cur.id,))
        return
    k = h(content)
    c.execute("INSERT OR IGNORE INTO blob(hash, content) VALUES (?, ?)", (k, content))
    complete = content == f.head
    if cur:
        c.execute("UPDATE rev SET content_hash=?, complete=?, updated_at=? WHERE id=?", (k, complete, now(), cur.id))
    else:
        c.execute("INSERT INTO rev(session_id, path, content_hash, complete, head_hash, created_at, updated_at) "
                  "VALUES (?,?,?,?,?,?,?)", (sid, f.path, k, complete, h(f.head), now(), now()))


def snapshot(sid: int, paths: list[str]) -> list[dict]:
    """Each file's review state this round (blob hash, None = not reviewed), for undo."""
    ctx = load(sid, only=set(paths))
    return [{"path": p, "hash": h(f.cur.content) if f and f.cur else None} for p in paths for f in [ctx.files.get(p)]]


def restore_files(sid: int, items: list[dict]) -> None:
    """Undo: put each file back to a `snapshot()` taken before a review action."""
    ctx = load(sid, only={it["path"] for it in items})
    with db() as c:
        for it in items:
            f = ctx.files.get(it["path"])
            if not f or f.head is None:
                continue
            if it["hash"] is None:
                if f.cur:
                    c.execute("DELETE FROM rev WHERE id=?", (f.cur.id,))
            else:
                row = c.execute("SELECT content FROM blob WHERE hash=?", (it["hash"],)).fetchone()
                if row:
                    _save(c, sid, f, row[0])


def match_hunks(want: list, have: list) -> list:
    """The `have` hunks meant by the client's `want` hunks (head-side ranges): overlapping ones, else the nearest
    within 3 lines — Monaco and difflib can place the same pure deletion a line or two apart."""
    out = []
    for w in want:
        hit = [hk for hk in have if overlaps((hk[2], hk[3]), (w[2], w[3]))]
        if not hit and have:
            gap = lambda hk: max(w[2] - hk[3], hk[2] - w[3])
            near = min(have, key=gap)
            hit = [near] if gap(near) <= 3 else []
        out += [hk for hk in hit if hk not in out]
    return out


def review_files(sid: int, paths: list[str]) -> None:
    ctx = load(sid, only=set(paths))
    with db() as c:
        for p in paths:
            f = ctx.files.get(p)
            if f and f.status != "reviewed":
                _save(c, sid, f, f.head or "")


def unreview_files(sid: int, paths: list[str]) -> None:
    """Undo: forget the most recent revision of each file."""
    with db() as c:
        for p in paths:
            c.execute("DELETE FROM rev WHERE id=(SELECT max(id) FROM rev WHERE session_id=? AND path=?)", (sid, p))


def review_hunks(sid: int, items: list[dict]) -> None:
    """items: [{path, action: review|unreview, anchor_hash, head_hash, hunks: [[os, oe, ms, me], ...]}]
    Hunks are in anchor -> head coordinates (0-based, end-exclusive line ranges)."""
    ctx = load(sid, only={it["path"] for it in items})
    with db() as c:
        for it in items:
            f = ctx.files.get(it["path"])
            if not f or f.binary:
                raise git.GitError(f"Cannot review chunks of {it['path']}")
            anchor, reviewed, head = f.anchor or "", f.reviewed or "", f.head or ""
            if (it["anchor_hash"], it["head_hash"]) != (h(anchor), h(head)):
                raise git.GitError("The file changed since the diff was loaded — reload and try again")
            if it.get("action", "review") == "review":
                todo = match_hunks(it["hunks"], hunks(reviewed, head))
                new = take_hunks(reviewed, head, [((a, b), (x, y)) for a, b, x, y in todo])
            else:
                eq = [op for op in difflib.SequenceMatcher(None, lines(reviewed), lines(head), autojunk=False)
                      .get_opcodes() if op[0] == "equal"]

                def to_reviewed(j: int) -> int:
                    for _, i1, _, j1, j2 in eq:
                        if j1 <= j <= j2:
                            return i1 + j - j1
                    raise git.GitError("That chunk is not reviewed")
                pairs = [((to_reviewed(ms), to_reviewed(me)), (os_, oe)) for os_, oe, ms, me in it["hunks"]]
                new = take_hunks(reviewed, anchor, pairs)
            _save(c, sid, f, new)
            f.revs = [r for r in f.revs if r is not f.cur]  # keep ctx consistent for repeated paths
            f.revs.append(Rev(0, new, new == head, h(head), now()))


def quick_win_groups(sid: int) -> list[dict]:
    ctx = load(sid)
    groups: dict[tuple[str, str], dict] = {}
    for f in sorted(ctx.files.values(), key=lambda f: f.path):
        if f.binary or f.anchor is None or f.head is None or f.anchor == f.head or not f.anchor:
            continue
        pending = f.pending_ranges()
        all_hunks = hunks(f.anchor, f.head)
        qs = quick_wins(f.path, f.anchor, f.head)
        for q in qs:
            ms, me = q["hunk"][2], q["hunk"][3]
            g = groups.setdefault((q["kind"], q["key"]), {"kind": q["kind"], "key": q["key"], "items": []})
            g["items"].append({"path": f.path, "anchor_hash": h(f.anchor), "head_hash": h(f.head),
                               "reviewed": not any(overlaps((ms, me), p) for p in pending),
                               "whole_file": len(qs) == len(all_hunks), **q})
    order = {"rename": 0, "comments": 1, "imports": 2, "whitespace": 3}
    return sorted(groups.values(), key=lambda g: (order[g["kind"]], -len(g["items"]), g["key"]))
