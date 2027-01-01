"""Zero-DLL Steam Workshop public Web API client.

Uses only Python standard library urllib to query:
- ISteamRemoteStorage/GetPublishedFileDetails/v1/ (batch mod metadata & preview URLs)
- ISteamRemoteStorage/GetCollectionDetails/v1/ (Workshop collection parser)
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
import threading
import time
from typing import Any, Callable
import urllib.error
import urllib.parse
import urllib.request

from l4d2_mm.core.scanner import _save_thumbnail
from l4d2_mm.core.vpk_reader import VPK_SIGNATURE

_PUBLISHED_DETAILS_URL = "https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/"
_COLLECTION_DETAILS_URL = "https://api.steampowered.com/ISteamRemoteStorage/GetCollectionDetails/v1/"
_WORKSHOP_ID_IN_TEXT_RE = re.compile(r"(?:\bid=|/sharedfiles/filedetails/\?id=)(\d{5,15})")
_PURE_DIGITS_RE = re.compile(r"^\d{5,15}$")

_USER_AGENT = "L4D2-Mod-Manager/1.0 (+https://github.com/zhuxusama/L4D2-Mod-Manager)"


def extract_workshop_id(url_or_id: str) -> str | None:
    text = url_or_id.strip()
    if _PURE_DIGITS_RE.match(text):
        return text
    m = _WORKSHOP_ID_IN_TEXT_RE.search(text)
    if m:
        return m.group(1)
    m2 = re.search(r"(\d{6,15})", text)
    return m2.group(1) if m2 else None


def _post_form(url: str, form_fields: dict[str, str], timeout: float = 15.0) -> dict[str, Any]:
    encoded = urllib.parse.urlencode(form_fields).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=encoded,
        headers={
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": _USER_AGENT,
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
    return json.loads(raw)


def fetch_published_file_details(
    workshop_ids: list[str],
    batch_size: int = 50,
    timeout: float = 18.0,
    include_removed: bool = True,
    max_workers: int = 6,
) -> list[dict[str, Any]]:
    """Fetch public Steam Workshop metadata for a list of workshop IDs concurrently."""
    clean_ids = [str(w).strip() for w in workshop_ids if str(w).strip().isdigit()]
    if not clean_ids:
        return []

    batches = [clean_ids[i : i + batch_size] for i in range(0, len(clean_ids), batch_size)]

    def _fetch_batch(batch: list[str]) -> list[dict[str, Any]]:
        payload: dict[str, str] = {"itemcount": str(len(batch))}
        for idx, wid in enumerate(batch):
            payload[f"publishedfileids[{idx}]"] = wid
        data = _post_form(_PUBLISHED_DETAILS_URL, payload, timeout=timeout)
        return data.get("response", {}).get("publishedfiledetails", [])

    raw_details: list[dict[str, Any]] = []
    if len(batches) == 1:
        raw_details = _fetch_batch(batches[0])
    else:
        with ThreadPoolExecutor(max_workers=min(max_workers, len(batches))) as pool:
            for batch_res in pool.map(_fetch_batch, batches):
                raw_details.extend(batch_res)

    results: list[dict[str, Any]] = []
    for item in raw_details:
        wid = str(item.get("publishedfileid") or "")
        if not wid:
            continue
        res_code = item.get("result")
        if res_code != 1:
            if include_removed:
                results.append(
                    {
                        "workshop_id": wid,
                        "ws_title": "",
                        "ws_author": "",
                        "ws_author_id": "",
                        "ws_preview_url": "",
                        "ws_file_url": "",
                        "ws_thumb_file": "",
                        "ws_description": "",
                        "ws_tags": [],
                        "ws_children": [],
                        "ws_updated_at": 0,
                        "ws_file_size": 0,
                        "ws_status": "removed",
                        "ws_subscriptions": 0,
                        "ws_favorited": 0,
                        "ws_views": 0,
                    }
                )
            continue

        status = "banned" if item.get("banned") else "ok"
        tags = [
            str(t.get("tag"))
            for t in (item.get("tags") or [])
            if isinstance(t, dict) and t.get("tag")
        ]
        children = [
            str(c.get("publishedfileid"))
            for c in (item.get("children") or [])
            if isinstance(c, dict) and c.get("publishedfileid")
        ]
        results.append(
            {
                "workshop_id": wid,
                "ws_title": str(item.get("title") or "").strip(),
                "ws_author": "",
                "ws_author_id": str(item.get("creator") or ""),
                "ws_preview_url": str(item.get("preview_url") or ""),
                "ws_file_url": str(item.get("file_url") or ""),
                "ws_thumb_file": "",
                "ws_description": str(item.get("description") or ""),
                "ws_tags": tags,
                "ws_children": children,
                "ws_updated_at": int(item.get("time_updated") or 0),
                "ws_file_size": int(item.get("file_size") or 0),
                "ws_status": status,
                "ws_subscriptions": int(item.get("subscriptions") or 0),
                "ws_favorited": int(item.get("favorited") or 0),
                "ws_views": int(item.get("views") or 0),
            }
        )
    return results


def lookup_workshop_item(url_or_id: str, timeout: float = 15.0) -> dict[str, Any]:
    """Fetch full details for a single Steam Workshop item URL or numeric ID."""
    wid = extract_workshop_id(url_or_id)
    if not wid:
        raise ValueError("无法识别工坊 ID，请粘贴有效的 Steam 创意工坊链接或数字 ID。")
    items = fetch_published_file_details([wid], timeout=timeout, include_removed=True)
    if not items or items[0]["ws_status"] == "removed":
        raise ValueError(f"工坊项目 #{wid} 未找到，可能已被作者删除或设为仅好友可见。")
    item = items[0]
    item["web_url"] = f"https://steamcommunity.com/sharedfiles/filedetails/?id={wid}"
    item["steam_uri"] = f"steam://url/CommunityFilePage/{wid}"
    return item


def download_preview_thumbnail(preview_url: str, workshop_id: str, thumbs_dir: Path, timeout: float = 10.0) -> str:
    """Download and cache a Workshop preview image locally."""
    if not preview_url:
        return ""
    dest = thumbs_dir / f"ws_{workshop_id}.jpg"
    if dest.is_file() and dest.stat().st_size > 0:
        return dest.name
    try:
        req = urllib.request.Request(preview_url, headers={"User-Agent": _USER_AGENT})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
        return _save_thumbnail(raw, dest)
    except Exception:
        return ""


def fetch_collection_manifest(url_or_id: str, timeout: float = 15.0) -> tuple[str, list[dict[str, Any]]]:
    """Lightweight single-call Steam API fetch returning ONLY (collection_id, ordered children)."""
    col_id = extract_workshop_id(url_or_id)
    if not col_id:
        raise ValueError("无法识别合集 ID，请粘贴有效的 Steam 创意工坊合集链接或数字 ID。")

    data = _post_form(
        _COLLECTION_DETAILS_URL,
        {"collectioncount": "1", "publishedfileids[0]": col_id},
        timeout=timeout,
    )
    collections = data.get("response", {}).get("collectiondetails", [])
    if not collections or collections[0].get("result") != 1:
        raise ValueError(f"未找到公开合集 (ID: {col_id})，请确认该合集已设为公开。")

    col = collections[0]
    raw_children = [
        {
            "id": str(c["publishedfileid"]),
            "sortorder": int(c.get("sortorder") or 0),
            "filetype": int(c.get("filetype") or 0),
        }
        for c in (col.get("children") or [])
        if isinstance(c, dict) and c.get("publishedfileid")
    ]
    raw_children.sort(key=lambda c: c["sortorder"])
    return col_id, raw_children


def assemble_collection_payload(
    col_id: str,
    col_meta: dict[str, Any],
    children: list[dict[str, Any]],
    details_by_id: dict[str, dict[str, Any]],
    added_ids: set[str] | None = None,
) -> dict[str, Any]:
    """Build structured collection response from manifest + cached/fetched metadata map."""
    added_set = added_ids or set()
    items: list[dict[str, Any]] = []
    sub_collections: list[dict[str, Any]] = []
    removed_count = 0
    tag_counts: dict[str, int] = {}

    for order_idx, child in enumerate(children, start=1):
        cid = str(child["id"])
        ftype = int(child.get("filetype") or 0)
        meta = details_by_id.get(cid)
        if not meta or meta.get("ws_status") == "removed":
            removed_count += 1
            continue

        if ftype == 2:
            sub_collections.append(
                {
                    "collection_id": cid,
                    "title": meta.get("ws_title") or f"Sub-Collection #{cid}",
                    "preview_url": meta.get("ws_preview_url") or "",
                    "url": f"https://steamcommunity.com/sharedfiles/filedetails/?id={cid}",
                    "steam_uri": f"steam://url/CommunityFilePage/{cid}",
                    "is_new": cid in added_set,
                }
            )
            continue

        tags = meta.get("ws_tags") or []
        for t in tags:
            tag_counts[t] = tag_counts.get(t, 0) + 1

        f_url = meta.get("ws_file_url") or ""
        items.append(
            {
                "order": order_idx,
                "workshop_id": cid,
                "title": meta.get("ws_title") or f"Workshop #{cid}",
                "preview_url": meta.get("ws_preview_url") or "",
                "file_url": f_url,
                "can_direct_download": bool(f_url),
                "file_size": int(meta.get("ws_file_size") or 0),
                "subscriptions": int(meta.get("ws_subscriptions") or 0),
                "favorited": int(meta.get("ws_favorited") or 0),
                "updated_at": int(meta.get("ws_updated_at") or 0),
                "description": meta.get("ws_description") or "",
                "tags": tags,
                "is_new": cid in added_set,
                "url": f"https://steamcommunity.com/sharedfiles/filedetails/?id={cid}",
                "steam_uri": f"steam://url/CommunityFilePage/{cid}",
            }
        )

    top_tags = [
        {"name": k, "count": v}
        for k, v in sorted(tag_counts.items(), key=lambda kv: (-kv[1], kv[0].lower()))
    ]

    return {
        "collection_id": col_id,
        "title": col_meta.get("ws_title") or col_meta.get("title") or f"Workshop Collection #{col_id}",
        "description": col_meta.get("ws_description") or col_meta.get("description") or "",
        "preview_url": col_meta.get("ws_preview_url") or col_meta.get("preview_url") or "",
        "url": f"https://steamcommunity.com/sharedfiles/filedetails/?id={col_id}",
        "steam_uri": f"steam://url/CommunityFilePage/{col_id}",
        "raw_child_count": len(children),
        "item_count": len(items),
        "removed_count": removed_count,
        "sub_collections": sub_collections,
        "tags": top_tags,
        "items": items,
    }


def fetch_collection_details(url_or_id: str, timeout: float = 20.0) -> dict[str, Any]:
    """Full uncached fetch of a Steam Workshop Collection's title and all child mod metadata."""
    col_id, children = fetch_collection_manifest(url_or_id, timeout=timeout)
    child_ids = [c["id"] for c in children]
    all_details = fetch_published_file_details(
        [col_id] + child_ids, timeout=timeout, include_removed=True
    )
    by_id = {d["workshop_id"]: d for d in all_details}
    return assemble_collection_payload(col_id, by_id.get(col_id, {}), children, by_id)


def download_workshop_vpk(
    item_meta: dict[str, Any],
    addons_dir: Path,
    thumbs_dir: Path | None = None,
    cancel_event: threading.Event | None = None,
    progress_cb: Callable[[int, int], None] | None = None,
    timeout: float = 30.0,
) -> dict[str, Any]:
    """Stream-download a public L4D2 Workshop VPK into addons/ws_<id>.vpk (Steam-safe)
    along with its cover thumbnail, verifying the Valve VPK signature before commit."""
    wid = str(item_meta["workshop_id"])
    file_url = str(item_meta.get("ws_file_url") or item_meta.get("file_url") or "").strip()
    if not file_url:
        raise ValueError(f"工坊项目 #{wid} 未提供公开 VPK 直链，请点击「Steam 打开」手动订阅。")

    addons_dir.mkdir(parents=True, exist_ok=True)
    dest_vpk = addons_dir / f"ws_{wid}.vpk"
    tmp_vpk = addons_dir / f"ws_{wid}.vpk.part"

    req = urllib.request.Request(file_url, headers={"User-Agent": _USER_AGENT})
    downloaded = 0
    total_size = int(item_meta.get("ws_file_size") or item_meta.get("file_size") or 0)
    first_chunk_checked = False

    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            cl = resp.headers.get("Content-Length")
            if cl and cl.isdigit():
                total_size = int(cl)
            with tmp_vpk.open("wb") as fh:
                while True:
                    if cancel_event and cancel_event.is_set():
                        raise InterruptedError("用户取消了下载")
                    chunk = resp.read(131072)
                    if not chunk:
                        break
                    if not first_chunk_checked:
                        first_chunk_checked = True
                        if len(chunk) >= 4:
                            sig = int.from_bytes(chunk[:4], "little")
                            if sig != VPK_SIGNATURE:
                                raise ValueError(f"下载内容不是有效的 VPK 文件 (magic=0x{sig:08x})")
                    fh.write(chunk)
                    downloaded += len(chunk)
                    if progress_cb:
                        progress_cb(downloaded, total_size)

        if downloaded < 16:
            raise ValueError("下载的文件为空或损坏")
        os.replace(tmp_vpk, dest_vpk)
    except Exception:
        if tmp_vpk.exists():
            try:
                tmp_vpk.unlink()
            except OSError:
                pass
        raise

    # Also fetch cover preview sibling image so it renders offline immediately
    preview_url = str(item_meta.get("ws_preview_url") or item_meta.get("preview_url") or "").strip()
    thumb_file = ""
    if preview_url:
        try:
            preq = urllib.request.Request(preview_url, headers={"User-Agent": _USER_AGENT})
            with urllib.request.urlopen(preq, timeout=12.0) as presp:
                img_bytes = presp.read()
            if img_bytes:
                _save_thumbnail(img_bytes, addons_dir / f"ws_{wid}.jpg", max_dim=512)
                if thumbs_dir:
                    thumb_file = _save_thumbnail(img_bytes, thumbs_dir / f"ws_{wid}.jpg", max_dim=420)
        except Exception:
            pass

    return {
        "workshop_id": wid,
        "filename": dest_vpk.name,
        "path": str(dest_vpk),
        "bytes": downloaded,
        "thumb_file": thumb_file,
    }
