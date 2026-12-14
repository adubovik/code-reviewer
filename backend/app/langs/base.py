"""Language plugin API.

To add a language: subclass LanguagePlugin in a new module under app/langs/ and add an instance to
PLUGINS in app/langs/__init__.py. Everything is optional except `name` and `extensions`.
"""
import posixpath
import re
from typing import Any

TEST_DIR = re.compile(r"(^|/)([\w.-]*[-_.])?(tests?|testing|__tests__|spec|specs)(/|$)", re.I)
IDENT = re.compile(r"[A-Za-z_$][\w$]*|\d[\w.]*|\S")


class LanguagePlugin:
    name: str = "text"
    extensions: tuple[str, ...] = ()

    def is_test(self, path: str) -> bool:
        return bool(TEST_DIR.search(path.rsplit("/", 1)[0] + "/")) if "/" in path else False

    def build_index(self, paths: list[str]) -> Any:
        """Build whatever lookup structure `dependencies` needs from all repo paths (no content)."""
        return None

    def dependencies(self, path: str, content: str, index: Any) -> set[str]:
        """Repo paths that `path` depends on (imports/uses)."""
        return set()

    def code_lines(self, content: str) -> list[str]:
        """Each line of `content` with comments/docstrings blanked out (same number of lines)."""
        return content.split("\n")

    def is_import(self, code_line: str) -> bool:
        return False


def common_prefix_len(a: str, b: str) -> int:
    return len(posixpath.commonpath([a, b])) if a and b else 0


def nearest(path: str, candidates: list[str]) -> str:
    """Among candidates, pick the one closest to `path` in the directory tree (deterministic)."""
    return max(sorted(candidates), key=lambda c: common_prefix_len(posixpath.dirname(path), posixpath.dirname(c)))


def strip_c_comments(src: str) -> str:
    """Blank out // and /* */ comments in C-like source, keeping strings and newlines intact."""
    out, i, n = [], 0, len(src)
    while i < n:
        c = src[i]
        if c == "/" and i + 1 < n and src[i + 1] == "/":
            j = src.find("\n", i)
            i = n if j < 0 else j
        elif c == "/" and i + 1 < n and src[i + 1] == "*":
            j = src.find("*/", i + 2)
            j = n if j < 0 else j + 2
            out.append("\n" * src.count("\n", i, j))
            i = j
        elif c in "\"'":
            if src.startswith('"""', i):
                j = src.find('"""', i + 3)
                j = n if j < 0 else j + 3
            else:
                j = i + 1
                while j < n and src[j] != c and src[j] != "\n":
                    j += 2 if src[j] == "\\" else 1
                j = min(j + 1, n)
            out.append(src[i:j])
            i = j
        else:
            out.append(c)
            i += 1
    return "".join(out)
