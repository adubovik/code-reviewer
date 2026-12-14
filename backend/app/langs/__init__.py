from .base import LanguagePlugin
from .java import JavaPlugin
from .python import PythonPlugin

PLUGINS: list[LanguagePlugin] = [PythonPlugin(), JavaPlugin()]
GENERIC = LanguagePlugin()
DOC_EXT = (".md", ".mdx", ".markdown", ".rst", ".adoc")


def plugin_for(path: str) -> LanguagePlugin | None:
    return next((p for p in PLUGINS if path.endswith(p.extensions)), None)


def category(path: str) -> str:
    """main | test | docs | other"""
    if path.lower().endswith(DOC_EXT):
        return "docs"
    plugin = plugin_for(path)
    if (plugin or GENERIC).is_test(path):
        return "test"
    if plugin:
        return "main"
    return "other"
