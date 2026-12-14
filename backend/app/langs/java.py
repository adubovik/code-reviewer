import posixpath
import re
from collections import defaultdict

from .base import LanguagePlugin, nearest, strip_c_comments

IMPORT = re.compile(r"^\s*import\s+(static\s+)?([\w.]+?)(\.\*)?\s*;", re.M)
STRING = re.compile(r'"(?:\\.|[^"\\\n])*"')
WORD = re.compile(r"\b[A-Z][\w$]*\b")


class JavaPlugin(LanguagePlugin):
    name = "java"
    extensions = (".java",)

    def is_test(self, path):
        stem = posixpath.basename(path)[:-5]
        return "/src/test/" in "/" + path or stem.endswith(("Test", "Tests", "IT")) or stem.startswith("Test") or super().is_test(path)

    def build_index(self, paths):
        """Index classes by every dotted path suffix (works without knowing source roots)."""
        classes, packages, by_dir = defaultdict(list), defaultdict(list), defaultdict(dict)
        for p in paths:
            if not p.endswith(".java"):
                continue
            parts = p[:-5].split("/")
            for k in range(len(parts)):
                classes[".".join(parts[k:])].append(p)
                if k < len(parts) - 1:
                    packages[".".join(parts[k:-1])].append(p)
            by_dir[posixpath.dirname(p)][parts[-1]] = p
        return {"classes": classes, "packages": packages, "by_dir": by_dir}

    def dependencies(self, path, content, index):
        code = strip_c_comments(content)
        deps = set()
        for m in IMPORT.finditer(code):
            parts = m[2].split(".")
            if m[3] and not m[1]:  # import a.b.*
                deps.update(index["packages"].get(m[2], []))
                continue
            for k in range(len(parts), 1, -1):  # handle nested classes / static members
                if cands := index["classes"].get(".".join(parts[:k])):
                    deps.add(nearest(path, cands))
                    break
        siblings = index["by_dir"].get(posixpath.dirname(path), {})
        body = STRING.sub('""', IMPORT.sub("", code))
        for word in set(WORD.findall(body)):
            if word in siblings:
                deps.add(siblings[word])
        deps.discard(path)
        return deps

    def code_lines(self, content):
        return strip_c_comments(content).split("\n")

    def is_import(self, code_line):
        s = code_line.strip()
        return s.startswith(("import ", "package "))
