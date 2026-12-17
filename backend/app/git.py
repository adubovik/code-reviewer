"""Thin wrappers over the git / gh CLIs."""
import json
import os
import re
import subprocess
from pathlib import Path

DATA_DIR = Path(os.environ.get("DATA_DIR", Path(__file__).resolve().parents[2] / "data"))
MAX_BLOB = 2_000_000


class GitError(Exception):
    pass


def run(cmd: list[str], input: bytes | None = None, cwd: str | None = None) -> bytes:
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0"}
    r = subprocess.run(cmd, input=input, capture_output=True, cwd=cwd, env=env)
    if r.returncode:
        raise GitError(r.stderr.decode(errors="replace").strip() or f"{cmd[0]} failed")
    return r.stdout


def git(repo: str, *args: str, input: bytes | None = None) -> bytes:
    return run(["git", "-c", "safe.directory=*", "-C", repo, *args], input=input)


def gh_json(*args: str):
    return json.loads(run(["gh", *args]) or b"null")


# ---------- repo sources ----------

GH_URL = re.compile(r"(?:https?://)?github\.com/([\w.-]+)/([\w.-]+?)(?:\.git)?(?:/pull/(\d+))?(?:[/?#].*)?$")
GH_SHORT = re.compile(r"^([\w.-]+)/([\w.-]+)$")


def parse_source(source: str) -> dict:
    """'owner/repo', a GitHub repo/PR URL, or an absolute local path."""
    source = source.strip()
    if m := GH_URL.match(source):
        return {"kind": "github", "owner": m[1], "name": m[2], "pr": int(m[3]) if m[3] else None}
    if source.startswith(("/", "~")):
        path = os.path.expanduser(source)
        if not os.path.isdir(path):
            raise GitError(f"Local path not found: {path}")
        top = git(path, "rev-parse", "--show-toplevel").decode().strip()
        return {"kind": "local", "path": top}
    if m := GH_SHORT.match(source):
        return {"kind": "github", "owner": m[1], "name": m[2], "pr": None}
    raise GitError("Expected a GitHub URL, owner/repo, or an absolute local path")


def github_repo_path(owner: str, name: str) -> str:
    return str(DATA_DIR / "repos" / owner / f"{name}.git")


def ensure_github_clone(owner: str, name: str) -> str:
    path = github_repo_path(owner, name)
    if not os.path.isdir(path):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        run(["git", "clone", "--bare", "--quiet", f"https://github.com/{owner}/{name}.git", path])
    return path


def fetch_github(path: str, pr: int | None = None) -> None:
    specs = ["+refs/heads/*:refs/heads/*"]
    if pr:
        specs.append(f"+refs/pull/{pr}/head:refs/pull/{pr}/head")
    git(path, "fetch", "--quiet", "--prune", "origin", *specs)


def pr_info(owner: str, name: str, pr: int) -> dict:
    return gh_json("pr", "view", str(pr), "-R", f"{owner}/{name}",
                   "--json", "number,title,baseRefName,headRefName,url,state")


def list_refs(repo: str) -> list[str]:
    out = git(repo, "for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads", "refs/remotes")
    return [r for r in out.decode().splitlines() if not r.endswith("/HEAD")]


TRUNKS = ("main", "master", "development", "dev")


def guess_base(repo: str, head: str, refs: list[str]) -> str:
    """The trunk `head` was branched from: of the trunks present (local, else origin/), the one `head` has the fewest
    commits on top of — the most recent fork point. '' when the repo has none."""
    cands = [t if t in refs else f"origin/{t}" for t in TRUNKS if t in refs or f"origin/{t}" in refs]
    ahead = lambda t: int(git(repo, "rev-list", "--count", f"{t}..{head}").decode())
    return min(cands, key=ahead, default="")  # ties: TRUNKS order


# ---------- reading ----------

def rev_parse(repo: str, ref: str) -> str:
    return git(repo, "rev-parse", "--verify", "--quiet", f"{ref}^{{commit}}").decode().strip()


def merge_base(repo: str, base: str, head: str) -> str:
    """Where `head` forked off `base`, counting every copy of that branch (local and on each remote): after merging an
    updated origin/main into the head, a stale local main must not drag the merged-in upstream commits into the diff."""
    full = git(repo, "for-each-ref", "--format=%(refname)", f"refs/heads/{base}", f"refs/remotes/{base}").decode().split()
    name = next((r.split("/", 2)[2] if r.startswith("refs/heads/") else r.split("/", 3)[3]
                 for r in full if r in (f"refs/heads/{base}", f"refs/remotes/{base}")), None)
    copies = [base]  # a sha or tag: just itself
    if name:
        out = git(repo, "for-each-ref", "--format=%(refname)", f"refs/heads/{name}", f"refs/remotes/*/{name}").decode()
        copies = [r for r in out.split() if r == f"refs/heads/{name}" or r.split("/", 3)[3:] == [name]]
    # with several copies, git takes the newest commit of any of them that head contains
    return git(repo, "merge-base", head, *copies).decode().strip()


def ls_tree(repo: str, rev: str) -> dict[str, str]:
    """path -> blob sha (files only)."""
    out = git(repo, "ls-tree", "-r", "-z", rev).decode(errors="replace")
    res = {}
    for entry in out.split("\0"):
        if not entry:
            continue
        meta, path = entry.split("\t", 1)
        _mode, typ, sha = meta.split()
        if typ == "blob":
            res[path] = sha
    return res


def changed_files(repo: str, base: str, head: str) -> list[tuple[str, str, str]]:
    """[(status, old_path, new_path)] with rename detection."""
    out = git(repo, "diff", "--name-status", "-z", "-M", base, head).decode(errors="replace")
    parts = out.split("\0")
    res, i = [], 0
    while i < len(parts) and parts[i]:
        st = parts[i]
        if st[0] in "RC":
            res.append((st[0], parts[i + 1], parts[i + 2]))
            i += 3
        else:
            res.append((st[0], parts[i + 1], parts[i + 1]))
            i += 2
    return res


def read_blobs(repo: str, shas: list[str]) -> dict[str, str | None]:
    """sha -> text (None for binary/oversized)."""
    shas = list(dict.fromkeys(s for s in shas if s))
    if not shas:
        return {}
    out = git(repo, "cat-file", "--batch", input=("\n".join(shas) + "\n").encode())
    res, pos = {}, 0
    for sha in shas:
        nl = out.index(b"\n", pos)
        header = out[pos:nl].split()
        pos = nl + 1
        if header[-1] == b"missing":
            res[sha] = None
            continue
        size = int(header[2])
        data = out[pos:pos + size]
        pos += size + 1
        res[sha] = None if size > MAX_BLOB or b"\0" in data[:8000] else data.decode("utf-8", errors="replace")
    return res


def blob_shas_at(repo: str, specs: list[str]) -> dict[str, str | None]:
    """'rev:path' -> blob sha (None if missing)."""
    if not specs:
        return {}
    out = git(repo, "cat-file", "--batch-check", input=("\n".join(specs) + "\n").encode()).decode()
    res = {}
    for spec, line in zip(specs, out.splitlines()):
        parts = line.split()
        res[spec] = parts[0] if len(parts) == 3 and parts[1] == "blob" else None
    return res


def file_commits(repo: str, base: str | None, head: str, path: str) -> list[dict]:
    rng = f"{base}..{head}" if base else head
    out = git(repo, "log", "--format=%H%x1f%s%x1f%an%x1f%at", rng, "--", path).decode(errors="replace")
    res = []
    for line in out.splitlines():
        sha, subject, author, ts = line.split("\x1f")
        res.append({"sha": sha, "subject": subject, "author": author, "time": int(ts)})
    return res[::-1]  # oldest first
