"""Application paths, Steam/L4D2 auto-discovery, and configuration helpers."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

from l4d2_mm.core.vdf_parser import decode_text_bytes, parse_vdf

PACKAGE_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = PACKAGE_DIR.parent
UI_DIR = PACKAGE_DIR / "ui"
RULES_DIR = PACKAGE_DIR / "rules"


def get_data_dir() -> Path:
    """Return writable data directory (supports L4D2_MM_DATA_DIR override for tests/portable)."""
    env_dir = os.environ.get("L4D2_MM_DATA_DIR")
    base = Path(env_dir) if env_dir else (PROJECT_ROOT / "data")
    base.mkdir(parents=True, exist_ok=True)
    return base


def get_db_path() -> Path:
    return get_data_dir() / "manager.db"


def get_thumbs_dir() -> Path:
    d = get_data_dir() / "thumbs"
    d.mkdir(parents=True, exist_ok=True)
    return d


def get_slot_icons_dir() -> Path:
    d = get_data_dir() / "slot_icons"
    d.mkdir(parents=True, exist_ok=True)
    return d


def get_backups_dir() -> Path:
    d = get_data_dir() / "backups"
    d.mkdir(parents=True, exist_ok=True)
    return d


def normalize_l4d2_dir(raw_path: str | Path) -> Path:
    """Accept either the Steam game root ('Left 4 Dead 2') or 'Left 4 Dead 2/left4dead2'
    and return the resolved 'left4dead2' content directory."""
    p = Path(raw_path).expanduser()
    if p.name.lower() == "addons" and p.parent.name.lower() == "left4dead2":
        return p.parent
    sub = p / "left4dead2"
    if sub.is_dir():
        return sub
    return p


def detect_steam_path() -> Path | None:
    """Locate Steam installation path on Windows via registry or common defaults."""
    try:
        import winreg  # type: ignore

        for root, subkey, value_name in (
            (winreg.HKEY_CURRENT_USER, r"Software\Valve\Steam", "SteamPath"),
            (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Valve\Steam", "InstallPath"),
            (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Valve\Steam", "InstallPath"),
        ):
            try:
                with winreg.OpenKey(root, subkey) as key:
                    val, _ = winreg.QueryValueEx(key, value_name)
                    if val:
                        candidate = Path(str(val))
                        if candidate.is_dir():
                            return candidate
            except OSError:
                continue
    except ImportError:
        pass

    for fallback in (
        Path(r"C:\Program Files (x86)\Steam"),
        Path(r"C:\Program Files\Steam"),
        Path(r"D:\Steam"),
    ):
        if fallback.is_dir():
            return fallback
    return None


def _read_steam_library_paths(steam_path: Path) -> list[Path]:
    libs: list[Path] = [steam_path]
    seen = {str(steam_path).lower()}
    vdf_file = steam_path / "steamapps" / "libraryfolders.vdf"
    if not vdf_file.is_file():
        return libs

    try:
        text = decode_text_bytes(vdf_file.read_bytes())
        parsed = parse_vdf(text, allow_escapes=True)
        root = parsed.get("libraryfolders") or parsed.get("LibraryFolders") or parsed
        if isinstance(root, dict):
            for val in root.values():
                raw = None
                if isinstance(val, dict):
                    raw = val.get("path") or val.get("Path")
                elif isinstance(val, str):
                    raw = val
                if raw:
                    p = Path(str(raw).replace("\\\\", "\\"))
                    key = str(p).lower()
                    if key not in seen and p.is_dir():
                        seen.add(key)
                        libs.append(p)
    except Exception:
        pass
    return libs


def detect_l4d2_installations() -> list[dict[str, Any]]:
    """Scan all Steam libraries and rank detected Left 4 Dead 2 installations."""
    steam_path = detect_steam_path()
    libraries = _read_steam_library_paths(steam_path) if steam_path else []

    candidates: list[dict[str, Any]] = []
    seen: set[str] = set()

    for lib in libraries:
        game_root = lib / "steamapps" / "common" / "Left 4 Dead 2"
        l4d2_dir = game_root / "left4dead2"
        if not l4d2_dir.is_dir():
            continue
        norm = str(l4d2_dir.resolve()).lower()
        if norm in seen:
            continue
        seen.add(norm)

        addons_dir = l4d2_dir / "addons"
        vpk_count = 0
        if addons_dir.is_dir():
            vpk_count += sum(1 for f in addons_dir.glob("*.vpk"))
            ws_dir = addons_dir / "workshop"
            if ws_dir.is_dir():
                vpk_count += sum(1 for f in ws_dir.glob("*.vpk"))

        has_exe = (game_root / "left4dead2.exe").is_file()
        has_addonlist = (l4d2_dir / "addonlist.txt").is_file()

        candidates.append(
            {
                "l4d2_dir": str(l4d2_dir),
                "game_root": str(game_root),
                "has_exe": has_exe,
                "has_addonlist": has_addonlist,
                "vpk_count": vpk_count,
                "score": (1000 if has_exe else 0) + (200 if has_addonlist else 0) + vpk_count,
            }
        )

    candidates.sort(key=lambda c: c["score"], reverse=True)
    return candidates


def default_vault_dir(l4d2_dir: str | Path) -> Path:
    """Place the isolation vault on the same drive next to left4dead2/ for instant atomic moves."""
    p = normalize_l4d2_dir(l4d2_dir)
    return p.parent / "_l4d2_mm_vault"


DEFAULT_SETTINGS: dict[str, Any] = {
    "l4d2_dir": "",
    "vault_dir": "",
    "disable_mode": "addonlist",  # "addonlist" (soft) | "vault" (hard isolation)
    "vault_use_hardlink": False,
    "lock_addonlist_readonly": False,
    "launch_options": ["-novid", "-console"],
    "custom_launch_args": "",
    "view_mode": "grid",          # "grid" | "list"
    "slot_cover_mode": "official",  # "official" (QAQM Wiki artwork) | "mod" (equipped skin cover)
    "theme": "dark",
    "external_vpk_tool": "",
    "auto_bundle_maps": True,
}
