"""Hard-isolation Vault manager (same-drive atomic move / NTFS hardlink)
and zero-dependency Windows L4D2 running-process detector."""

from __future__ import annotations

import os
from pathlib import Path
import re
import shutil
import subprocess
import time

_MULTI_DIR_RE = re.compile(r"^(.+)_dir\.vpk$", re.IGNORECASE)
_PROC_CACHE: tuple[float, bool] = (0.0, False)


class GameRunningError(RuntimeError):
    """Raised when attempting physical VPK moves while Left 4 Dead 2 is running."""


def is_l4d2_running(fresh: bool = False) -> bool:
    """Return True if left4dead2.exe is currently running on Windows.

    Uses a short 3-second TTL cache for UI status checks so every click stays instant;
    destructive/physical file moves pass fresh=True for an immediate check.
    """
    global _PROC_CACHE
    if os.name != "nt":
        return False
    now = time.monotonic()
    if not fresh and (now - _PROC_CACHE[0]) < 3.0:
        return _PROC_CACHE[1]
    try:
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        out = subprocess.check_output(
            ["tasklist", "/FI", "IMAGENAME eq left4dead2.exe", "/FO", "CSV", "/NH"],
            stderr=subprocess.DEVNULL,
            creationflags=creationflags,
            timeout=3,
        )
        running = b"left4dead2.exe" in out.lower()
    except Exception:
        running = False
    _PROC_CACHE = (now, running)
    return running


def _collect_vpk_and_chunks(vpk_path: Path) -> list[Path]:
    """If *vpk_path* is foo_dir.vpk, include all sibling foo_000.vpk, foo_001.vpk chunks."""
    files = [vpk_path]
    m = _MULTI_DIR_RE.match(vpk_path.name)
    if m and vpk_path.parent.is_dir():
        prefix = m.group(1)
        chunk_re = re.compile(rf"^{re.escape(prefix)}_\d{{3}}\.vpk$", re.IGNORECASE)
        for sib in sorted(vpk_path.parent.glob("*.vpk")):
            if chunk_re.match(sib.name):
                files.append(sib)
    return files


def _same_drive(a: Path, b: Path) -> bool:
    return a.drive.lower() == b.drive.lower() if (a.drive and b.drive) else False


class VaultManager:
    """Manage physical isolation of disabled VPKs in a same-drive vault directory."""

    def __init__(self, l4d2_dir: str | Path, vault_dir: str | Path) -> None:
        self.addons_dir = Path(l4d2_dir) / "addons"
        self.vault_dir = Path(vault_dir)

    def active_path_for(self, mod_key: str) -> Path:
        return self.addons_dir / Path(mod_key)

    def vault_path_for(self, mod_key: str) -> Path:
        return self.vault_dir / Path(mod_key)

    def move_to_vault(self, mod_key: str, use_hardlink: bool = False) -> Path:
        """Isolate a mod out of addons/ so L4D2 will not even scan it at startup."""
        if is_l4d2_running(fresh=True):
            raise GameRunningError("检测到《求生之路2》正在运行，请先退出游戏后再进行隔离/移动操作，避免文件被占用。")

        src = self.active_path_for(mod_key)
        dst = self.vault_path_for(mod_key)
        if not src.exists():
            if dst.exists():
                return dst
            raise FileNotFoundError(f"未找到 Mod 文件: {src}")

        dst.parent.mkdir(parents=True, exist_ok=True)
        for s_file in _collect_vpk_and_chunks(src):
            d_file = dst.parent / s_file.name
            if use_hardlink and d_file.exists():
                # Vault already holds the master copy; just unlink the active hardlink
                try:
                    if os.path.samefile(s_file, d_file):
                        s_file.unlink()
                        continue
                except OSError:
                    pass
            if _same_drive(s_file, d_file):
                os.replace(s_file, d_file)
            else:
                shutil.move(str(s_file), str(d_file))
        return dst

    def restore_from_vault(self, mod_key: str, use_hardlink: bool = False) -> Path:
        """Bring a vaulted mod back into addons/ (atomic move or zero-copy NTFS hardlink)."""
        if is_l4d2_running(fresh=True):
            raise GameRunningError("检测到《求生之路2》正在运行，请先退出游戏后再进行恢复操作。")

        src = self.vault_path_for(mod_key)
        dst = self.active_path_for(mod_key)
        if not src.exists():
            if dst.exists():
                return dst
            raise FileNotFoundError(f"隔离仓库中未找到 Mod 文件: {src}")

        dst.parent.mkdir(parents=True, exist_ok=True)
        for s_file in _collect_vpk_and_chunks(src):
            d_file = dst.parent / s_file.name
            if d_file.exists():
                try:
                    if os.path.samefile(s_file, d_file):
                        continue
                except OSError:
                    pass
                d_file.unlink()
            if use_hardlink and _same_drive(s_file, d_file):
                try:
                    os.link(s_file, d_file)
                    continue
                except OSError:
                    pass
            if _same_drive(s_file, d_file):
                os.replace(s_file, d_file)
            else:
                shutil.move(str(s_file), str(d_file))
        return dst

    def delete_mod_files(self, mod_key: str) -> list[str]:
        """Permanently delete both active and vaulted copies (including multi-archive chunks)."""
        if is_l4d2_running(fresh=True):
            raise GameRunningError("检测到《求生之路2》正在运行，请先退出游戏后再删除 Mod 文件。")
        deleted: list[str] = []
        for root_path in (self.active_path_for(mod_key), self.vault_path_for(mod_key)):
            if root_path.exists():
                for f in _collect_vpk_and_chunks(root_path):
                    if f.exists():
                        f.unlink()
                        deleted.append(str(f))
        return deleted
