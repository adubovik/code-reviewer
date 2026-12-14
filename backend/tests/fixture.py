"""Builds a small Python repo whose `feature` branch is full of quick wins.

    python -m tests.fixture /some/dir
"""
import subprocess
import sys
from pathlib import Path

BASE = {
    "app/__init__.py": "",
    "app/users.py": 'def fetch_user(uid):\n    """Fetch a user."""\n    return {"id": uid}\n',
    "app/api.py": "from app.users import fetch_user\n\n\ndef get(uid):\n    return fetch_user(uid)\n",
    "app/admin.py": "from app import users\n\n\ndef ban(uid):\n    u = users.fetch_user(uid)\n    u['banned'] = True\n    return u\n",
    "app/docs.py": 'def area(r):\n    """Area of a circle."""\n    return 3.14159 * r * r\n',
    "app/util.py": "import os\nimport sys\n\n\ndef cwd():\n    return os.getcwd(), sys.argv\n",
    "app/fmt.py": "def add(a,b):\n    return a+b\n",
    "app/a.py": "def ping():\n    return 'a'\n",
    "app/b.py": "def pong():\n    return 'b'\n",
    "README.md": "# Fixture\n",
}
FEATURE = {
    "app/users.py": 'def load_user(uid):\n    """Fetch a user."""\n    return {"id": uid}\n',
    "app/api.py": "from app.users import load_user\n\n\ndef get(uid):\n    return load_user(uid)\n",
    "app/admin.py": "from app import users\n\n\ndef ban(uid):\n    u = users.load_user(uid)\n    u['banned'] = True\n    return u\n",
    "app/docs.py": 'def area(r):\n    """Return the area of a circle with radius r."""\n    return 3.14159 * r * r\n',
    "app/util.py": "import sys\nimport os\n\n\ndef cwd():\n    return os.getcwd(), sys.argv\n",
    "app/fmt.py": "def add(a, b):\n    return a + b\n",
    "app/a.py": "from app import b\n\n\ndef ping():\n    return 'a' + b.pong()\n",
    "app/b.py": "from app import a\n\n\ndef pong():\n    return 'b'\n\n\ndef both():\n    return a.ping()\n",
    "tests/test_users.py": "from app.users import load_user\n\n\ndef test_load():\n    assert load_user(1) == {'id': 1}\n",
    "README.md": "# Fixture\n\nNow with `load_user`.\n",
}


def write(root: Path, files: dict[str, str]) -> None:
    for p, text in files.items():
        (root / p).parent.mkdir(parents=True, exist_ok=True)
        (root / p).write_text(text)


def make(root: Path) -> Path:
    def g(*a):
        subprocess.run(["git", "-C", str(root), *a], check=True, capture_output=True)
    root.mkdir(parents=True, exist_ok=True)
    g("init", "-q", "-b", "main")
    g("config", "user.email", "fixture@example.com")
    g("config", "user.name", "Fixture")
    write(root, BASE)
    g("add", "-A")
    g("commit", "-qm", "base")
    g("checkout", "-qb", "feature")
    write(root, FEATURE)
    g("add", "-A")
    g("commit", "-qm", "feature: rename fetch_user, tidy up")
    g("checkout", "-q", "main")
    return root


if __name__ == "__main__":
    print(make(Path(sys.argv[1])))
