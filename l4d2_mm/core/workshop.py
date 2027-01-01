"""Zero-DLL Steam Workshop public Web API client.

Uses only Python standard library urllib to query:
- ISteamRemoteStorage/GetPublishedFileDetails/v1/ (batch mod metadata & preview URLs)
- ISteamRemoteStorage/GetCollectionDetails/v1/ (Workshop collection parser)
"""

from __future__ import annotations

import json
from pathlib import Path
import re
from typing import Any
import urllib.error
import urllib.parse
import urllib.request

from l4d2_mm.core.scanner import _save_thumbnail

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
    timeout: float = 15.0,
    include_removed: bool = True,
) -> list[dict[str, Any]]:
    """Fetch public Steam Workshop metadata for a list of workshop IDs."""
    clean_ids = [str(w).strip() for w in workshop_ids if str(w).strip().isdigit()]
    if not clean_ids:
        return []

    results: list[dict[str, Any]] = []
    for start in range(0, len(clean_ids), batch_size):
        batch = clean_ids[start : start + batch_size]
        payload: dict[str, str] = {"itemcount": str(len(batch))}
        for idx, wid in enumerate(batch):
            payload[f"publishedfileids[{idx}]"] = wid

        data = _post_form(_PUBLISHED_DETAILS_URL, payload, timeout=timeout)
        details = data.get("response", {}).get("publishedfiledetails", [])
        for item in details:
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


def fetch_collection_details(url_or_id: str, timeout: float = 15.0) -> dict[str, Any]:
    """Fetch a Steam Workshop Collection's title and all child item metadata."""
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
    child_ids = [
        str(c["publishedfileid"])
        for c in (col.get("children") or [])
        if isinstance(c, dict) and c.get("publishedfileid")
    ]

    # Fetch collection header + all children in one pass
    all_details = fetch_published_file_details([col_id] + child_ids, timeout=timeout, include_removed=False)
    by_id = {d["workshop_id"]: d for d in all_details}
    col_meta = by_id.get(col_id, {})

    items = []
    for cid in child_ids:
        meta = by_id.get(cid)
        items.append(
            {
                "workshop_id": cid,
                "title": meta["ws_title"] if meta else f"Workshop #{cid}",
                "preview_url": meta["ws_preview_url"] if meta else "",
                "file_size": meta["ws_file_size"] if meta else 0,
                "tags": meta["ws_tags"] if meta else [],
                "url": f"https://steamcommunity.com/sharedfiles/filedetails/?id={cid}",
            }
        )

    return {
        "collection_id": col_id,
        "title": col_meta.get("ws_title") or f"Workshop Collection #{col_id}",
        "description": col_meta.get("ws_description") or "",
        "url": f"https://steamcommunity.com/sharedfiles/filedetails/?id={col_id}",
        "item_count": len(items),
        "items": items,
    }
