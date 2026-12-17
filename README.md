# CodeReviewer

Review large (often LLM-generated) pull requests file by file, in dependency order, without ever re-reading a line you already approved.

- **Graph**: changed files laid out left → right by imports (dependencies first), with dependency cycles drawn in red. Drag to pan, scroll or pinch to zoom, and ⌘-drag a rectangle to select several files and review them as a batch (⌘/⇧-click adds single files).
- **Diff**: Monaco side-by-side or inline diff. You can review a whole file or individual chunks, and undo either.
- **Review rounds**: the app remembers the exact content you reviewed. When new commits arrive, the changed files turn amber and the diff starts at your last review. A timeline slider lets you compare any two of: base, each commit, each of your reviews, and head.
- **Quick wins** (⌥Q): renames (`foo → bar`), comment- or docstring-only changes, import-only changes and whitespace changes are grouped across files, so you can approve each group in one click.
- **Modes**:
  - *Review*: a GitHub PR, or base and head branches of a GitHub or local repo.
    Only the head's own changes are shown: the diff starts where the head last took in the base branch, from any copy of it (`main`, `origin/main`, …), so merging the latest base in doesn't add its changes, even while your local `main` is behind.
  - *Read*: every file from scratch, with private notes in the margins.
- **Comments**: private, or GitHub drafts that you publish together as one PR review.
- **Shortcuts**: VS Code style. ⌘P goes to a file, F8 opens the next unreviewed file, F7 moves to the next chunk, ⌘↵ reviews the file. Press `?` for the full list.

## Run

```sh
make start   # builds and starts the docker-compose stack in the background, then opens Chrome at http://localhost:8765
make stop
```

- The `gh` token is read from your host (`gh auth token`). Public repositories also work without it.
- Local repos: paste an absolute path under your home folder. `$HOME` is mounted read-only.
- All data (sessions, reviews, comments, clones) lives in the `data` docker volume.

Development: `make dev` (backend on :8765, Vite on :5173), `make lint test` (also run by GitHub CI on every push and PR).

## Adding a language

Subclass `LanguagePlugin` in `backend/app/langs/` and register it in `langs/__init__.py`. The methods to implement are:
- `dependencies()` — the imports, resolved to repo paths
- `code_lines()` — the source with comments removed, used for quick-wins detection
- `is_test()`
- `is_import()`

See `python.py` and `java.py`.
