"""Game launcher, OS shell helpers, and Drag-and-Drop VPK/archive importer."""

from __future__ import annotations

import os
from pathlib import Path
import shlex
import shutil
import subprocess
import urllib.parse
import webbrowser
import zipfile
from typing import Any

L4D2_STEAM_APPID = "550"


def launch_l4d2(
    l4d2_dir: str | Path,
    launch_options: list[str] | None = None,
    custom_args: str = "",
    map_name: str = "",
    prefer_steam_uri: bool = True,
) -> dict[str, Any]:
    """Launch Left 4 Dead 2 with optional flags and direct map load (+map <name>)."""
    args: list[str] = []
    if launch_options:
        args.extend(str(a).strip() for a in launch_options if str(a).strip())
    if custom_args.strip():
        try:
            args.extend(shlex.split(custom_args, posix=False))
        except ValueError:
            args.extend(custom_args.split())
    if map_name.strip():
        clean_map = map_name.strip().replace('"', "")
        args.extend(["+map", clean_map])

    arg_str = " ".join(args)

    if prefer_steam_uri:
        uri = f"steam://rungameid/{L4D2_STEAM_APPID}"
        if arg_str:
            uri += f"//{urllib.parse.quote(arg_str)}"
        if os.name == "nt":
            os.startfile(uri)  # type: ignore[attr-defined]
        else:
            webbrowser.open(uri)
        return {"method": "steam_uri", "command": uri}

    game_root = Path(l4d2_dir).parent
    exe = game_root / "left4dead2.exe"
    if not exe.is_file():
        raise FileNotFoundError(f"未找到游戏主程序: {exe}")

    subprocess.Popen([str(exe), *args], cwd=str(game_root))
    return {"method": "direct_exe", "command": f"{exe} {arg_str}".strip()}


def open_in_explorer(target_path: str | Path) -> None:
    p = Path(target_path)
    if os.name == "nt":
        if p.is_file():
            subprocess.Popen(["explorer", f"/select,{p}"])
        elif p.is_dir():
            subprocess.Popen(["explorer", str(p)])
        else:
            raise FileNotFoundError(f"路径不存在: {p}")
    else:
        webbrowser.open(p.as_uri())


def open_with_external_tool(tool_path: str, vpk_path: str | Path) -> None:
    tool = Path(tool_path)
    if not tool.is_file():
        raise FileNotFoundError("未配置有效的外部工具（如 GCFScape）路径，请在设置中指定。")
    subprocess.Popen([str(tool), str(vpk_path)])


def open_external_url(url: str) -> None:
    if not url.startswith(("https://", "http://", "steam://")):
        raise ValueError("不支持的链接协议")
    if os.name == "nt" and url.startswith("steam://"):
        os.startfile(url)  # type: ignore[attr-defined]
        return
    webbrowser.open(url)


def _unique_dest(dest_dir: Path, filename: str) -> Path:
    base = Path(filename).name
    candidate = dest_dir / base
    if not candidate.exists():
        return candidate
    stem = candidate.stem
    suffix = candidate.suffix
    idx = 1
    while True:
        alt = dest_dir / f"{stem}_{idx}{suffix}"
        if not alt.exists():
            return alt
        idx += 1


def import_mod_files(
    source_paths: list[str | Path],
    l4d2_dir: str | Path,
    overwrite: bool = False,
) -> dict[str, Any]:
    """Import dropped/selected .vpk or archive (.zip/.7z) files into left4dead2/addons/."""
    addons_dir = Path(l4d2_dir) / "addons"
    addons_dir.mkdir(parents=True, exist_ok=True)

    imported: list[str] = []
    skipped: list[dict[str, str]] = []

    for raw in source_paths:
        src = Path(raw)
        if not src.is_file():
            skipped.append({"path": str(src), "reason": "不是有效文件"})
            continue

        ext = src.suffix.lower()
        if ext == ".vpk":
            dest = (addons_dir / src.name) if overwrite else _unique_dest(addons_dir, src.name)
            shutil.copy2(src, dest)
            imported.append(dest.name)
        elif ext == ".zip":
            try:
                with zipfile.ZipFile(src, "r") as zf:
                    vpk_members = [m for m in zf.infolist() if not m.is_dir() and m.filename.lower().endswith(".vpk")]
                    if not vpk_members:
                        skipped.append({"path": src.name, "reason": "压缩包内未找到 .vpk 文件"})
                        continue
                    for member in vpk_members:
                        safe_name = Path(member.filename).name
                        if not safe_name:
                            continue
                        dest = (addons_dir / safe_name) if overwrite else _unique_dest(addons_dir, safe_name)
                        with zf.open(member, "r") as rfh, dest.open("wb") as wfh:
                            shutil.copyfileobj(rfh, wfh)
                        imported.append(dest.name)
            except Exception as exc:
                skipped.append({"path": src.name, "reason": f"ZIP 解压失败: {exc}"})
        elif ext == ".7z":
            try:
                import py7zr  # type: ignore
            except ImportError:
                skipped.append({"path": src.name, "reason": "未安装 py7zr，请先解压出 .vpk 或转存 .zip 后拖入"})
                continue
            try:
                import tempfile

                with tempfile.TemporaryDirectory() as td:
                    with py7zr.SevenZipFile(src, mode="r") as z7:
                        targets = [n for n in z7.getnames() if n.lower().endswith(".vpk")]
                        if not targets:
                            skipped.append({"path": src.name, "reason": "7z 包内未找到 .vpk 文件"})
                            continue
                        z7.extract(path=td, targets=targets)
                    for found in Path(td).rglob("*.vpk"):
                        dest = (addons_dir / found.name) if overwrite else _unique_dest(addons_dir, found.name)
                        shutil.copy2(found, dest)
                        imported.append(dest.name)
            except Exception as exc:
                skipped.append({"path": src.name, "reason": f"7z 解压失败: {exc}"})
        else:
            skipped.append({"path": src.name, "reason": f"不支持的文件类型 ({ext})，支持 .vpk / .zip"})

    return {
        "imported": imported,
        "skipped": skipped,
    }
