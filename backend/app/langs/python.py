import ast
import io
import posixpath
import tokenize
from collections import defaultdict

from .base import LanguagePlugin, nearest


class PythonPlugin(LanguagePlugin):
    name = "python"
    extensions = (".py", ".pyi")

    def is_test(self, path):
        base = posixpath.basename(path)
        return base.startswith("test_") or base.endswith("_test.py") or base == "conftest.py" or super().is_test(path)

    def build_index(self, paths):
        """dotted-name suffix -> files, e.g. 'a/b/c.py' is reachable as 'c', 'b.c', 'a.b.c'."""
        idx = defaultdict(list)
        for p in paths:
            if not p.endswith(self.extensions):
                continue
            parts = p.rsplit(".", 1)[0].split("/")
            if parts[-1] == "__init__":
                parts = parts[:-1]
            for k in range(len(parts)):
                idx[".".join(parts[k:])].append(p)
        return {"names": idx, "paths": set(paths)}

    def dependencies(self, path, content, index):
        try:
            tree = ast.parse(content)
        except (SyntaxError, ValueError):
            return set()
        names, paths = index["names"], index["paths"]
        deps = set()

        def resolve_abs(dotted: str) -> str | None:
            parts = dotted.split(".")
            for k in range(len(parts), 0, -1):  # longest prefix that is a module
                if cands := names.get(".".join(parts[:k])):
                    return nearest(path, cands)
            return None

        def resolve_rel(level: int, module: str | None, name: str) -> str | None:
            base = posixpath.dirname(path).split("/") if posixpath.dirname(path) else []
            base = base[: len(base) - (level - 1)] if level > 1 else base
            for dotted in ([f"{module}.{name}"] if module else [name]) + ([module] if module else []):
                stem = "/".join(base + dotted.split("."))
                for cand in (f"{stem}.py", f"{stem}/__init__.py", f"{stem}.pyi"):
                    if cand in paths:
                        return cand
            return None

        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                deps.update(resolve_abs(a.name) for a in node.names)
            elif isinstance(node, ast.ImportFrom):
                for a in node.names:
                    if node.level:
                        deps.add(resolve_rel(node.level, node.module, a.name))
                    elif node.module:
                        deps.add(resolve_abs(f"{node.module}.{a.name}"))
        deps.discard(None)
        deps.discard(path)
        return deps

    def code_lines(self, content):
        lines = content.split("\n")
        blank = set()
        try:
            for node in ast.walk(ast.parse(content)):
                if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)) and node.body:
                    first = node.body[0]
                    if isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant) and isinstance(first.value.value, str):
                        blank.update(range(first.lineno - 1, first.end_lineno or first.lineno))
            cuts = {}
            for tok in tokenize.generate_tokens(io.StringIO(content).readline):
                if tok.type == tokenize.COMMENT:
                    cuts[tok.start[0] - 1] = tok.start[1]
            out = []
            for i, line in enumerate(lines):
                if i in blank:
                    out.append("")
                else:
                    out.append(line[: cuts[i]] if i in cuts else line)
            return out
        except (SyntaxError, ValueError, tokenize.TokenError, IndentationError):
            return ["" if l.lstrip().startswith("#") else l for l in lines]

    def is_import(self, code_line):
        s = code_line.strip()
        return s.startswith(("import ", "from "))
