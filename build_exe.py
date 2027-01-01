"""Build a lightweight standalone Windows portable folder with PyInstaller.

Usage:
    python build_exe.py
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def main() -> int:
    cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--windowed",
        "--icon",
        str(ROOT / "l4d2_mm" / "ui" / "assets" / "app.ico"),
        "--name",
        "L4D2-Mod-Manager",
        "--add-data",
        f"{ROOT / 'l4d2_mm' / 'ui'};l4d2_mm/ui",
        "--add-data",
        f"{ROOT / 'l4d2_mm' / 'rules'};l4d2_mm/rules",
        "--hidden-import",
        "webview",
        str(ROOT / "app.py"),
    ]
    print("Running:", " ".join(cmd))
    return subprocess.call(cmd, cwd=str(ROOT))


if __name__ == "__main__":
    raise SystemExit(main())
