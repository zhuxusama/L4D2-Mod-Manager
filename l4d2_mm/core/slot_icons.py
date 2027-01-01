"""Fetch and locally cache official Left 4 Dead 2 slot portraits/renders
from the Left 4 Dead Wiki (MediaWiki public JSON API).

Stores clean RGBA-preserved PNG thumbnails under data/slot_icons/<slot_id>.png
so the repository stays ultra-lightweight while every official Survivor,
Infected, Weapon, Melee, and Item slot displays genuine official artwork.
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
import io
import json
from pathlib import Path
from typing import Any
import urllib.parse
import urllib.request

_WIKI_API = "https://left4dead.fandom.com/api.php"
_USER_AGENT = "L4D2-Mod-Manager/1.0 (+https://github.com/zhuxusama/L4D2-Mod-Manager)"

try:
    from PIL import Image  # type: ignore

    _HAS_PIL = True
except ImportError:
    _HAS_PIL = False


def _api_get(params: dict[str, str], timeout: float = 20.0) -> dict[str, Any]:
    url = f"{_WIKI_API}?{urllib.parse.urlencode(params)}"
    req = urllib.request.Request(url, headers={"User-Agent": _USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", errors="replace"))


def resolve_wiki_image_urls(
    slots: list[dict[str, Any]],
    thumb_width: int = 440,
) -> dict[str, str]:
    """Resolve slot_id -> direct official image URL from Left 4 Dead Wiki."""
    page_slots = [(s["id"], s["wiki_page"]) for s in slots if s.get("wiki_page")]
    file_slots = [(s["id"], s["wiki_file"]) for s in slots if s.get("wiki_file")]

    urls: dict[str, str] = {}

    # 1. Batch resolve wiki_page -> pageimages thumbnail
    for start in range(0, len(page_slots), 30):
        batch = page_slots[start : start + 30]
        data = _api_get(
            {
                "action": "query",
                "titles": "|".join(t for _, t in batch),
                "prop": "pageimages",
                "pithumbsize": str(thumb_width),
                "format": "json",
                "redirects": "1",
            }
        )
        q = data.get("query", {})
        norm_map = {n["from"]: n["to"] for n in q.get("normalized", [])}
        redir_map = {r["from"]: r["to"] for r in q.get("redirects", [])}
        by_title: dict[str, str] = {}
        for page in q.get("pages", {}).values():
            src = (page.get("thumbnail") or {}).get("source") or ""
            if src:
                by_title[page.get("title", "")] = src

        for sid, raw_title in batch:
            t = norm_map.get(raw_title, raw_title)
            t = redir_map.get(t, t)
            if t in by_title:
                urls[sid] = by_title[t]

    # 2. Batch resolve explicit wiki_file -> imageinfo URL
    for start in range(0, len(file_slots), 30):
        batch = file_slots[start : start + 30]
        data = _api_get(
            {
                "action": "query",
                "titles": "|".join(f for _, f in batch),
                "prop": "imageinfo",
                "iiprop": "url",
                "iiurlwidth": str(thumb_width),
                "format": "json",
            }
        )
        q = data.get("query", {})
        norm_map = {n["from"]: n["to"] for n in q.get("normalized", [])}
        by_title = {}
        for page in q.get("pages", {}).values():
            infos = page.get("imageinfo") or []
            if infos:
                src = infos[0].get("thumburl") or infos[0].get("url") or ""
                if src:
                    by_title[page.get("title", "")] = src

        for sid, raw_file in batch:
            t = norm_map.get(raw_file, raw_file)
            if t in by_title:
                urls[sid] = by_title[t]

    return urls


def _save_slot_png(raw_bytes: bytes, dest: Path, max_dim: int = 440) -> bool:
    if not raw_bytes:
        return False
    dest.parent.mkdir(parents=True, exist_ok=True)
    if _HAS_PIL:
        try:
            with Image.open(io.BytesIO(raw_bytes)) as img:
                if img.mode not in ("RGBA", "RGB"):
                    img = img.convert("RGBA")
                img.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)
                img.save(dest, format="PNG", optimize=True)
            return True
        except Exception:
            pass
    try:
        dest.write_bytes(raw_bytes)
        return True
    except OSError:
        return False


def _download_one(sid: str, url: str, dest: Path, timeout: float = 15.0) -> tuple[str, bool, str]:
    try:
        req = urllib.request.Request(url, headers={"User-Agent": _USER_AGENT})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
        ok = _save_slot_png(raw, dest)
        return sid, ok, "" if ok else "保存图片失败"
    except Exception as exc:
        return sid, False, str(exc)


def sync_official_slot_icons(
    slots: list[dict[str, Any]],
    slot_icons_dir: Path,
    force: bool = False,
    max_workers: int = 8,
) -> dict[str, Any]:
    """Download missing (or all, when force=True) official L4D2 slot artwork concurrently."""
    slot_icons_dir.mkdir(parents=True, exist_ok=True)
    eligible = [s for s in slots if s.get("wiki_page") or s.get("wiki_file")]
    targets = [
        s
        for s in eligible
        if force or not (slot_icons_dir / f"{s['id']}.png").is_file()
    ]
    if not targets:
        return {"total_eligible": len(eligible), "downloaded": 0, "skipped": len(eligible), "failed": []}

    url_map = resolve_wiki_image_urls(targets)
    downloaded = 0
    failed: list[dict[str, str]] = []

    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        futures = {
            pool.submit(_download_one, s["id"], url_map[s["id"]], slot_icons_dir / f"{s['id']}.png"): s["id"]
            for s in targets
            if s["id"] in url_map
        }
        for s in targets:
            if s["id"] not in url_map:
                failed.append({"slot_id": s["id"], "error": "Wiki 未找到对应官图"})

        for fut in as_completed(futures):
            sid, ok, err = fut.result()
            if ok:
                downloaded += 1
            else:
                failed.append({"slot_id": sid, "error": err})

    return {
        "total_eligible": len(eligible),
        "downloaded": downloaded,
        "skipped": len(eligible) - len(targets),
        "failed": failed,
    }


def save_custom_slot_icon(slot_id: str, image_path: str | Path, slot_icons_dir: Path) -> Path:
    """Import a user-chosen local image as a slot's custom poster icon."""
    src = Path(image_path)
    if not src.is_file():
        raise FileNotFoundError(f"图片文件不存在: {src}")
    dest = slot_icons_dir / f"{slot_id}.png"
    ok = _save_slot_png(src.read_bytes(), dest)
    if not ok:
        raise ValueError("无法读取或转换该图片文件。")
    return dest
