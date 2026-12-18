import json
import os
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import db as dbm
from . import git, service
from .db import db, now

app = FastAPI(title="CodeReviewer")
dbm.init()


@app.exception_handler(git.GitError)
def git_error(_: Request, e: git.GitError):
    return JSONResponse({"detail": str(e)}, status_code=400)


# ---------- sessions ----------

class NewSession(BaseModel):
    kind: str = "review"            # read | review
    source: str
    base: str | None = None
    head: str | None = None


@app.get("/api/sessions")
def list_sessions():
    with db() as c:
        rows = c.execute("SELECT * FROM session ORDER BY opened_at DESC").fetchall()
        # a file's latest revision says whether it's fully reviewed or still in progress
        # ponytail: ignores invalidation by newer commits (needs git per session); the session view has the exact count
        counts = {r["session_id"]: (r["done"], r["partial"]) for r in c.execute(
            "SELECT session_id, sum(complete) done, sum(1 - complete) partial FROM rev r "
            "WHERE id = (SELECT max(id) FROM rev WHERE session_id = r.session_id AND path = r.path) GROUP BY session_id")}
    return [{**service.public_session(dict(r)), "reviewed_files": counts.get(r["id"], (0, 0))[0],
             "partial_files": counts.get(r["id"], (0, 0))[1]} for r in rows]


@app.post("/api/sessions")
def create_session(body: NewSession):
    src = git.parse_source(body.source)
    base, head, title, pr = body.base, body.head, None, src.get("pr")
    if src["kind"] == "github":
        repo = git.ensure_github_clone(src["owner"], src["name"])
        if pr:
            info = git.pr_info(src["owner"], src["name"], pr)
            base, head, title = info["baseRefName"], f"refs/pull/{pr}/head", f"#{pr} {info['title']}"
            body.kind = "review"
        git.fetch_github(repo, pr)
        head = head or git.git(repo, "symbolic-ref", "--short", "HEAD").decode().strip()
        label = f"{src['owner']}/{src['name']}"
    else:
        repo = src["path"]
        head = head or git.git(repo, "rev-parse", "--abbrev-ref", "HEAD").decode().strip()
        label = os.path.basename(repo)
    if body.kind == "review" and not base:
        raise git.GitError("Choose a base branch for a review session")
    s = {"kind": body.kind, "repo_path": repo, "head_ref": head, "base_ref": base}
    service.resolve(s)  # validates refs
    title = title or (f"{label} · {head}" if body.kind == "read" else f"{label} · {base}…{head}")
    with db() as c:
        sid = c.execute(
            "INSERT INTO session(kind, source, repo_kind, repo_path, owner, name, pr, base_ref, head_ref, title, "
            "fetched_at, created_at, opened_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (body.kind, body.source, src["kind"], repo, src.get("owner"), src.get("name"), pr, base, head, title,
             now() if src["kind"] == "github" else None, now(), now())).lastrowid
    return {"id": sid}


@app.delete("/api/sessions/{sid}")
def delete_session(sid: int):
    with db() as c:
        c.execute("DELETE FROM session WHERE id=?", (sid,))
    return {}


@app.get("/api/refs")
def refs(source: str):
    """Branches (and open PRs for GitHub) to populate the new-session form."""
    src = git.parse_source(source)
    prs = []
    if src["kind"] == "github":
        repo = git.ensure_github_clone(src["owner"], src["name"])
        git.fetch_github(repo)
        try:
            prs = git.gh_json("pr", "list", "-R", f"{src['owner']}/{src['name']}", "--limit", "50",
                              "--json", "number,title,headRefName,baseRefName")
        except git.GitError:
            pass
        default = git.git(repo, "symbolic-ref", "--short", "HEAD").decode().strip()
        refs = git.list_refs(repo)
        base, head = default, ""
    else:
        repo = src["path"]
        default = git.git(repo, "rev-parse", "--abbrev-ref", "HEAD").decode().strip()
        refs = git.list_refs(repo)
        # on a trunk: that's the base, the head is up to the user; on anything else: it's the feature branch under
        # review, based on the trunk it was branched from
        if default in git.TRUNKS or default == "HEAD":  # HEAD = detached
            base, head = (default if default != "HEAD" else git.guess_base(repo, "HEAD", refs)), ""
        else:
            base, head = git.guess_base(repo, default, refs), default
    return {"refs": refs, "default": default, "base": base, "head": head, "prs": prs, "pr": src.get("pr")}


@app.get("/api/sessions/{sid}/state")
def state(sid: int):
    with db() as c:
        c.execute("UPDATE session SET opened_at=? WHERE id=?", (now(), sid))
    return service.state(sid)


@app.post("/api/sessions/{sid}/refresh")
def refresh(sid: int):
    s = service.get_session(sid)
    if s["repo_kind"] == "github":
        git.fetch_github(s["repo_path"], s["pr"])
        with db() as c:
            c.execute("UPDATE session SET fetched_at=? WHERE id=?", (now(), sid))
    return service.state(sid)


@app.get("/api/sessions/{sid}/file")
def file(sid: int, path: str):
    return service.file_detail(sid, path)


# ---------- review actions ----------

class Paths(BaseModel):
    paths: list[str]



class HunkItems(BaseModel):
    items: list[dict]


@app.post("/api/sessions/{sid}/review")
def review(sid: int, body: Paths):
    undo = service.snapshot(sid, body.paths)
    service.review_files(sid, body.paths)
    return {"undo": undo}


@app.post("/api/sessions/{sid}/unreview")
def unreview(sid: int, body: Paths):
    service.unreview_files(sid, body.paths)
    return {}


@app.post("/api/sessions/{sid}/hunks")
def hunks(sid: int, body: HunkItems):
    undo = service.snapshot(sid, list(dict.fromkeys(i["path"] for i in body.items)))
    service.review_hunks(sid, body.items)
    return {"undo": undo}


@app.post("/api/sessions/{sid}/restore")
def restore(sid: int, body: HunkItems):
    service.restore_files(sid, body.items)
    return {}


@app.get("/api/sessions/{sid}/quickwins")
def quickwins(sid: int):
    return service.quick_win_groups(sid)


# ---------- comments ----------

class CommentIn(BaseModel):
    path: str
    line: int | None = None
    end_line: int | None = None
    start_col: int | None = None
    end_col: int | None = None
    ref: str | None = None
    body: str
    visibility: str = "private"


class CommentPatch(BaseModel):
    body: str | None = None
    visibility: str | None = None


@app.get("/api/sessions/{sid}/comments")
def comments(sid: int):
    with db() as c:
        return [dict(r) for r in c.execute("SELECT * FROM comment WHERE session_id=? ORDER BY path, line, id", (sid,))]


@app.post("/api/sessions/{sid}/comments")
def add_comment(sid: int, body: CommentIn):
    ctx = service.resolve(service.get_session(sid))
    with db() as c:
        cid = c.execute("INSERT INTO comment(session_id, path, line, end_line, start_col, end_col, ref, body, visibility, "
                        "state, head_sha, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                        (sid, body.path, body.line, body.end_line, body.start_col, body.end_col, body.ref, body.body,
                         body.visibility, "draft", ctx[0], now())).lastrowid
    return {"id": cid}


@app.patch("/api/sessions/{sid}/comments/{cid}")
def edit_comment(sid: int, cid: int, body: CommentPatch):
    with db() as c:
        for k, v in body.model_dump(exclude_none=True).items():
            c.execute(f"UPDATE comment SET {k}=? WHERE id=? AND session_id=?", (v, cid, sid))
    return {}


@app.delete("/api/sessions/{sid}/comments/{cid}")
def delete_comment(sid: int, cid: int):
    with db() as c:
        c.execute("DELETE FROM comment WHERE id=? AND session_id=?", (cid, sid))
    return {}


class Publish(BaseModel):
    body: str = ""
    event: str = "COMMENT"          # COMMENT | APPROVE | REQUEST_CHANGES


@app.post("/api/sessions/{sid}/comments/publish")
def publish(sid: int, body: Publish):
    """Publish all GitHub-visible drafts as one PR review (like GitHub's 'Finish your review')."""
    s = service.get_session(sid)
    if not s["pr"]:
        raise git.GitError("Only sessions created from a GitHub pull request can publish comments")
    head, _ = service.resolve(s)
    with db() as c:
        drafts = c.execute("SELECT * FROM comment WHERE session_id=? AND visibility='github' AND state='draft'",
                           (sid,)).fetchall()
    inline = [{"path": d["path"], "line": d["end_line"] or d["line"], "side": "RIGHT", "body": d["body"],
               **({"start_line": d["line"], "start_side": "RIGHT"} if (d["end_line"] or 0) > d["line"] else {})}
              for d in drafts if d["line"]]
    notes = "\n\n".join(f"**{d['path']}**: {d['body']}" for d in drafts if not d["line"])
    payload = {"commit_id": head, "event": body.event, "body": "\n\n".join(x for x in (body.body, notes) if x),
               "comments": inline}
    if not payload["body"] and not inline and body.event != "APPROVE":
        raise git.GitError("Nothing to publish")
    res = json.loads(git.run(["gh", "api", "-X", "POST", f"repos/{s['owner']}/{s['name']}/pulls/{s['pr']}/reviews",
                              "--input", "-"], input=json.dumps(payload).encode()))
    with db() as c:
        c.executemany("UPDATE comment SET state='published', error=NULL WHERE id=?", [(d["id"],) for d in drafts])
    return {"url": res.get("html_url"), "published": len(drafts)}


# ---------- static frontend ----------

static = Path(os.environ.get("STATIC_DIR", Path(__file__).resolve().parents[2] / "frontend" / "dist"))
if static.is_dir():
    app.mount("/", StaticFiles(directory=static, html=True), name="static")

