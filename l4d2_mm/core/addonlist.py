"""Read, write, lock (Windows Read-Only), and rollingly back up L4D2 addonlist.txt.

Priority rule in Left 4 Dead 2:
- TOP entries in addonlist.txt have HIGHEST priority (override mods listed below).
- Value "1" = enabled, "0" = disabled.
- Workshop items use Windows backslash format: "workshop\\123456789.vpk".
"""

from __future__ import annotations

import ctypes
from dataclasses import dataclass
from datetime import datetime
import os
from pathlib import Path
import shutil
import stat
from typing import Iterable

from l4d2_mm.core.vdf_parser import decode_text_bytes, dump_vdf_pairs, parse_vdf_pairs

_WIN_FILE_ATTRIBUTE_READONLY = 0x1
_WIN_INVALID_FILE_ATTRIBUTES = 0xFFFFFFFF


@dataclass(slots=True)
class AddonListEntry:
    mod_key: str        # Canonical lowercase forward-slash key: "workshop/123.vpk" or "foo.vpk"
    raw_key: str        # Original key formatted for addonlist.txt: "workshop\\123.vpk" or "foo.vpk"
    enabled: bool
    order_index: int


def canonical_mod_key(raw_key: str) -> str:
    """Normalize an addonlist key or relative VPK path into canonical lowercase forward-slash form."""
    return raw_key.strip().replace("\\", "/").lstrip("/").lower()


def to_addonlist_key(mod_key_or_rel: str) -> str:
    """Convert canonical/relative path to L4D2 Windows addonlist.txt key format."""
    cleaned = mod_key_or_rel.strip().replace("/", "\\").lstrip("\\")
    return cleaned


def is_file_readonly(path: Path) -> bool:
    if not path.exists():
        return False
    if os.name == "nt":
        try:
            attrs = ctypes.windll.kernel32.GetFileAttributesW(str(path))
            if attrs != _WIN_INVALID_FILE_ATTRIBUTES:
                return bool(attrs & _WIN_FILE_ATTRIBUTE_READONLY)
        except Exception:
            pass
    mode = path.stat().st_mode
    return not bool(mode & stat.S_IWRITE)


def set_file_readonly(path: Path, readonly: bool) -> bool:
    """Set or clear the read-only attribute on Windows (or POSIX fallback)."""
    if not path.exists():
        return False
    if os.name == "nt":
        try:
            kernel32 = ctypes.windll.kernel32
            attrs = kernel32.GetFileAttributesW(str(path))
            if attrs == _WIN_INVALID_FILE_ATTRIBUTES:
                return False
            if readonly:
                new_attrs = attrs | _WIN_FILE_ATTRIBUTE_READONLY
            else:
                new_attrs = attrs & ~_WIN_FILE_ATTRIBUTE_READONLY
            return bool(kernel32.SetFileAttributesW(str(path), new_attrs))
        except Exception:
            pass
    mode = path.stat().st_mode
    new_mode = (mode & ~stat.S_IWRITE) if readonly else (mode | stat.S_IWRITE)
    os.chmod(path, new_mode)
    return True


class AddonListManager:
    """Atomic manager for <left4dead2>/addonlist.txt with backups and read-only lock."""

    def __init__(self, l4d2_dir: str | Path, backups_dir: str | Path, max_backups: int = 15) -> None:
        self.l4d2_dir = Path(l4d2_dir)
        self.path = self.l4d2_dir / "addonlist.txt"
        self.backups_dir = Path(backups_dir)
        self.backups_dir.mkdir(parents=True, exist_ok=True)
        self.max_backups = max_backups

    def is_locked(self) -> bool:
        return is_file_readonly(self.path)

    def set_locked(self, locked: bool) -> bool:
        if not self.path.exists():
            return False
        return set_file_readonly(self.path, locked)

    def read_entries(self) -> list[AddonListEntry]:
        """Parse addonlist.txt into an ordered list of AddonListEntry (deduplicated)."""
        if not self.path.is_file():
            return []
        text = decode_text_bytes(self.path.read_bytes())
        _root, pairs = parse_vdf_pairs(text)

        entries: list[AddonListEntry] = []
        seen: set[str] = set()
        for raw_key, raw_val in pairs:
            key = canonical_mod_key(raw_key)
            if not key or key in seen:
                continue
            seen.add(key)
            enabled = str(raw_val).strip() not in ("0", "false", "False", "")
            entries.append(
                AddonListEntry(
                    mod_key=key,
                    raw_key=raw_key,
                    enabled=enabled,
                    order_index=len(entries),
                )
            )
        return entries

    def read_state_map(self) -> tuple[dict[str, bool], list[str]]:
        """Return (mod_key -> enabled, ordered_mod_keys)."""
        entries = self.read_entries()
        state = {e.mod_key: e.enabled for e in entries}
        order = [e.mod_key for e in entries]
        return state, order

    def create_backup(self, tag: str = "") -> Path | None:
        if not self.path.is_file():
            return None
        stamp = datetime.now().strftime("%Y%m%d_%H%M%S_%f")[:18]
        suffix = f"_{tag}" if tag else ""
        dest = self.backups_dir / f"addonlist_{stamp}{suffix}.txt"
        shutil.copy2(self.path, dest)
        self._prune_backups()
        return dest

    def _prune_backups(self) -> None:
        files = sorted(
            self.backups_dir.glob("addonlist_*.txt"),
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        for old in files[self.max_backups :]:
            try:
                old.unlink()
            except OSError:
                pass

    def list_backups(self) -> list[dict]:
        files = sorted(
            self.backups_dir.glob("addonlist_*.txt"),
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        out = []
        for f in files:
            st = f.stat()
            out.append(
                {
                    "filename": f.name,
                    "path": str(f),
                    "size": st.st_size,
                    "mtime": st.st_mtime,
                }
            )
        return out

    def restore_backup(self, filename: str, keep_readonly: bool = False) -> bool:
        src = self.backups_dir / Path(filename).name
        if not src.is_file():
            raise FileNotFoundError(f"Backup not found: {filename}")
        was_locked = self.is_locked()
        if was_locked:
            set_file_readonly(self.path, False)
        self.create_backup(tag="before_restore")
        tmp = self.path.with_suffix(".txt.tmp")
        shutil.copy2(src, tmp)
        os.replace(tmp, self.path)
        if keep_readonly or was_locked:
            set_file_readonly(self.path, True)
        return True

    def write_entries(
        self,
        ordered_items: Iterable[tuple[str, bool]],
        lock_readonly: bool | None = None,
        backup: bool = True,
    ) -> None:
        """Atomically write ordered (addonlist_key, enabled) pairs to addonlist.txt.

        Preserves or updates Windows read-only lock safely.
        """
        was_locked = self.is_locked()
        if backup and self.path.is_file():
            self.create_backup()

        pairs: list[tuple[str, str]] = []
        seen: set[str] = set()
        for key, enabled in ordered_items:
            norm = canonical_mod_key(key)
            if not norm or norm in seen:
                continue
            seen.add(norm)
            pairs.append((to_addonlist_key(key), "1" if enabled else "0"))

        content = dump_vdf_pairs("AddonList", pairs)
        self.path.parent.mkdir(parents=True, exist_ok=True)

        if was_locked:
            set_file_readonly(self.path, False)

        tmp = self.path.with_suffix(".txt.tmp")
        tmp.write_text(content, encoding="utf-8", newline="")
        os.replace(tmp, self.path)

        should_lock = was_locked if lock_readonly is None else lock_readonly
        if should_lock:
            set_file_readonly(self.path, True)
