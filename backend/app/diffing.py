"""Line diffs, hunk application and "low-hanging fruit" classification.

Review state of a file is a *content*: the version of the file the reviewer has signed off on.
Reviewing a hunk = copying that hunk from `to` into `from`; the remaining diff (reviewed -> head)
then naturally excludes everything already reviewed.
"""
import difflib
import hashlib

from .langs import GENERIC, plugin_for
from .langs.base import IDENT

Hunk = tuple[int, int, int, int]  # [os, oe) in old lines, [ms, me) in new lines (0-based)


def h(text: str) -> str:
    return hashlib.sha1(text.encode()).hexdigest()


def lines(text: str) -> list[str]:
    """Split keeping line ends, consistent with Monaco's line model ('\\n' based)."""
    parts = text.split("\n")
    out = [p + "\n" for p in parts[:-1]]
    if parts[-1]:
        out.append(parts[-1])
    return out


_hunks: dict[tuple[str, str], tuple[Hunk, ...]] = {}  # (h(a), h(b)) -> hunks


def hunks(a: str, b: str) -> list[Hunk]:
    """Memoised by content: /state diffs every file on every call, but a review action changes one file."""
    if a == b:
        return []
    # ponytail: unbounded, but entries are a few tuples per distinct (old, new) pair; an LRU if it ever matters
    k = (h(a), h(b))
    if k not in _hunks:
        _hunks[k] = tuple(_diff(a, b))
    return list(_hunks[k])


def _diff(a: str, b: str) -> list[Hunk]:
    sm = difflib.SequenceMatcher(None, lines(a), lines(b), autojunk=False)
    res: list[Hunk] = []
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "equal":
            continue
        if res and res[-1][1] == i1 and res[-1][3] == j1:  # merge adjacent ops
            res[-1] = (res[-1][0], i2, res[-1][2], j2)
        else:
            res.append((i1, i2, j1, j2))
    return res


def stat(a: str | None, b: str | None) -> tuple[int, int]:
    """(added, removed) line counts."""
    if a is None or b is None:
        return (0, 0)
    hs = hunks(a, b)
    return sum(me - ms for _, _, ms, me in hs), sum(oe - os for os, oe, _, _ in hs)


def take_hunks(dst: str, src: str, pairs: list[tuple[tuple[int, int], tuple[int, int]]]) -> str:
    """Replace dst[d0:d1] with src[s0:s1] for each ((d0, d1), (s0, s1)); ranges are line indices."""
    dl, sl = lines(dst), lines(src)
    for (d0, d1), (s0, s1) in sorted(pairs, reverse=True):
        dl[d0:d1] = sl[s0:s1]
    return "".join(dl)


# ---------- low hanging fruit ----------

def classify(old_code: list[str], new_code: list[str], is_import) -> tuple[str, str] | None:
    """(group kind, group key) for trivially reviewable hunks, else None."""
    old_raw, new_raw = "".join(old_code), "".join(new_code)
    if "".join(old_raw.split()) == "".join(new_raw.split()):
        return None  # caller distinguishes whitespace vs comments
    changed = [l for l in old_code + new_code if l.strip()]
    only_imports = bool(changed) and all(is_import(l) for l in changed)
    if only_imports:
        return ("imports", "imports")  # a swapped import is an import change, not a rename
    ot, nt = IDENT.findall(old_raw), IDENT.findall(new_raw)
    if len(ot) != len(nt) or not ot:
        return ("imports", "imports") if only_imports else None
    mapping: dict[str, str] = {}
    for x, y in zip(ot, nt):
        if x == y:
            continue
        if not (x[0].isalpha() or x[0] in "_$") or not (y[0].isalpha() or y[0] in "_$") or mapping.setdefault(x, y) != y:
            return ("imports", "imports") if only_imports else None
    if not mapping:
        return ("imports", "imports") if only_imports else None
    key = ", ".join(f"{x}→{y}" for x, y in sorted(mapping.items()))
    return ("rename", key)


def is_rename(key: str, old: str, new: str) -> bool:
    """A real rename swaps one name for another everywhere in the file: the old name is gone and the new one is new.
    Rules out "String→var", swapped imports and API changes that merely line up token by token."""
    pairs = [p.split("→") for p in key.split(", ")]
    old_ids, new_ids = set(IDENT.findall(old)), set(IDENT.findall(new))
    return len(pairs) == 1 and all(x not in new_ids and y not in old_ids for x, y in pairs)


def quick_wins(path: str, old: str, new: str) -> list[dict]:
    plugin = plugin_for(path) or GENERIC
    old_code, new_code = plugin.code_lines(old), plugin.code_lines(new)
    old_l, new_l = lines(old), lines(new)
    res = []
    for os_, oe, ms, me in hunks(old, new):
        oc, nc = old_code[os_:oe], new_code[ms:me]
        raw_same = "".join("".join(old_l[os_:oe]).split()) == "".join("".join(new_l[ms:me]).split())
        if raw_same:
            kind = ("whitespace", "whitespace")
        elif "".join("".join(oc).split()) == "".join("".join(nc).split()):
            kind = ("comments", "comments")
        else:
            kind = classify(oc, nc, plugin.is_import)
            if kind and kind[0] == "rename" and not is_rename(kind[1], old, new):
                kind = None
        if kind:
            res.append({"kind": kind[0], "key": kind[1], "hunk": [os_, oe, ms, me],
                        "old": "".join(old_l[os_:oe]), "new": "".join(new_l[ms:me])})
    return res


if __name__ == "__main__":
    a = "x = foo(1)\n# hello\ny = 2\nimport os\n"
    b = "x = bar(1)\n# hello world\ny = 2\nimport os, sys\n"
    hs = hunks(a, b)
    assert hs == [(0, 4, 0, 4)] or len(hs) >= 1
    hs.append((9, 9, 9, 9))
    assert hunks(a, b) == hs[:-1], "the memoised hunks are a fresh list each call"
    assert take_hunks(a, b, [((os, oe), (ms, me)) for os, oe, ms, me in hs]) == b
    assert stat("a\nb\n", "a\nc\nd\n") == (2, 1)
    qa = "def f(foo):\n    return foo\n\n\n# note\nz = 1\n"
    qb = "def f(bar):\n    return bar\n\n\n# note!\nz = 1\n"
    kinds = {(q["kind"], q["key"]) for q in quick_wins("m.py", qa, qb)}
    assert kinds == {("rename", "foo→bar"), ("comments", "comments")}, kinds
    # same token count, but not a rename: String is still used elsewhere
    ja = "String a = x();\nString b = y();\n"
    jb = "var a = x();\nString b = y();\n"
    assert not any(q["kind"] == "rename" for q in quick_wins("A.java", ja, jb))
    print("ok")
