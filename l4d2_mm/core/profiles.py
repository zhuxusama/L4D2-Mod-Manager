"""Profiles (global & per-category), Versus Pure-Mode snapshots,
and Co-op Friend Mod List export / diff alignment."""

from __future__ import annotations

import base64
import json
import re
import time
import uuid
from typing import Any
import zlib

from l4d2_mm.db import Database

VERSUS_SNAPSHOT_ID = "__versus_snapshot__"
SHARE_PREFIX = "L4D2MM1:"


def create_profile_id() -> str:
    return f"prof_{uuid.uuid4().hex[:10]}"


def compute_scoped_apply(
    profile_enabled_keys: list[str],
    scope: str,
    current_enabled_order: list[str],
    all_mods_by_key: dict[str, dict[str, Any]],
) -> list[str]:
    """Compute the resulting ordered list of enabled mod_keys after applying a profile.

    - scope == 'all': replaces all non-missing enabled mods with profile_enabled_keys
      (optionally preserving maps? No, 'all' replaces everything; 'all_no_maps' preserves maps;
      a specific category id like 'survivors' only replaces mods in that category).
    """
    valid_profile_keys = [k for k in profile_enabled_keys if k in all_mods_by_key]

    if scope == "all":
        return valid_profile_keys

    if scope == "all_keep_maps":
        kept_maps = [
            k for k in current_enabled_order
            if k in all_mods_by_key and all_mods_by_key[k]["category"] == "maps"
        ]
        non_maps = [
            k for k in valid_profile_keys
            if all_mods_by_key[k]["category"] != "maps"
        ]
        seen: set[str] = set()
        merged: list[str] = []
        for k in non_maps + kept_maps:
            if k not in seen:
                seen.add(k)
                merged.append(k)
        return merged

    # Single-category partial replacement: keep all other categories in their existing order,
    # replace only mods belonging to *scope* with the profile's entries for that scope.
    kept_others = [
        k for k in current_enabled_order
        if k in all_mods_by_key and all_mods_by_key[k]["category"] != scope
    ]
    scoped_new = [
        k for k in valid_profile_keys
        if all_mods_by_key[k]["category"] == scope
    ]
    seen_s: set[str] = set()
    out: list[str] = []
    for k in kept_others + scoped_new:
        if k not in seen_s:
            seen_s.add(k)
            out.append(k)
    return out


def export_profile_json(profile: dict[str, Any], mods_by_key: dict[str, dict[str, Any]]) -> str:
    payload = {
        "format": "l4d2-mod-manager-profile",
        "version": 1,
        "exported_at": int(time.time()),
        "name": profile["name"],
        "description": profile.get("description", ""),
        "scope": profile.get("scope", "all"),
        "mods": [
            {
                "mod_key": k,
                "workshop_id": mods_by_key[k]["workshop_id"] if k in mods_by_key else "",
                "title": mods_by_key[k]["display_title"] if k in mods_by_key else k,
                "category": mods_by_key[k]["category"] if k in mods_by_key else "",
            }
            for k in profile.get("enabled_keys", [])
        ],
    }
    return json.dumps(payload, ensure_ascii=False, indent=2)


def parse_imported_profile_json(raw_text: str) -> dict[str, Any]:
    data = json.loads(raw_text)
    name = str(data.get("name") or "导入的预设").strip()
    scope = str(data.get("scope") or "all").strip()
    description = str(data.get("description") or "").strip()
    keys: list[str] = []
    if isinstance(data.get("mods"), list):
        for item in data["mods"]:
            if isinstance(item, dict) and item.get("mod_key"):
                keys.append(str(item["mod_key"]).lower())
            elif isinstance(item, str):
                keys.append(item.lower())
    elif isinstance(data.get("enabled_keys"), list):
        keys = [str(k).lower() for k in data["enabled_keys"]]
    return {
        "name": name,
        "scope": scope,
        "description": description,
        "enabled_keys": keys,
    }


def export_friend_share_bundle(
    enabled_order: list[str],
    mods_by_key: dict[str, dict[str, Any]],
) -> dict[str, str]:
    """Export enabled mods as both a readable Markdown list and a compact share code."""
    entries = []
    md_lines = [
        f"# L4D2 开黑 Mod 清单 (共 {len(enabled_order)} 个已启用)",
        "",
    ]
    for idx, mk in enumerate(enabled_order, start=1):
        m = mods_by_key.get(mk)
        if not m:
            continue
        wid = m["workshop_id"]
        title = m["display_title"]
        entries.append(
            {
                "k": mk,
                "w": wid,
                "t": title,
                "h": (m.get("content_hash") or "")[:12],
                "c": m["category"],
            }
        )
        if wid:
            md_lines.append(
                f"{idx}. [{title}](https://steamcommunity.com/sharedfiles/filedetails/?id={wid}) (`{m['category']}`)"
            )
        else:
            md_lines.append(f"{idx}. {title} (`本地 VPK: {m['filename']}`)")

    compact_json = json.dumps({"v": 1, "m": entries}, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    compressed = zlib.compress(compact_json, level=9)
    share_code = SHARE_PREFIX + base64.urlsafe_b64encode(compressed).decode("ascii")

    md_lines.extend(["", "---", "**L4D2 Mod Manager 分享码（整行复制给好友即可一键对比）：**", f"`{share_code}`"])
    return {
        "share_code": share_code,
        "markdown": "\n".join(md_lines),
        "count": str(len(entries)),
    }


def parse_friend_share_input(raw_text: str) -> list[dict[str, str]]:
    """Parse either a L4D2MM1:... share code, exported JSON, or raw pasted Steam Workshop links/IDs."""
    text = raw_text.strip()
    if not text:
        return []

    # 1. Embedded share code anywhere in pasted text (e.g. pasted Markdown message)
    m_code = re.search(r"L4D2MM1:([A-Za-z0-9_\-=]+)", text)
    if m_code:
        raw_b64 = m_code.group(1)
        data = json.loads(zlib.decompress(base64.urlsafe_b64decode(raw_b64)).decode("utf-8"))
        return [
            {
                "mod_key": str(it.get("k") or "").lower(),
                "workshop_id": str(it.get("w") or ""),
                "title": str(it.get("t") or it.get("k") or ""),
                "content_hash": str(it.get("h") or ""),
                "category": str(it.get("c") or ""),
            }
            for it in data.get("m", [])
        ]

    # 2. Raw JSON profile or list
    if text.startswith("{") or text.startswith("["):
        try:
            obj = json.loads(text)
            raw_list = obj.get("mods", []) if isinstance(obj, dict) else obj
            out = []
            for it in raw_list:
                if isinstance(it, dict):
                    out.append(
                        {
                            "mod_key": str(it.get("mod_key") or it.get("k") or "").lower(),
                            "workshop_id": str(it.get("workshop_id") or it.get("w") or ""),
                            "title": str(it.get("title") or it.get("t") or ""),
                            "content_hash": str(it.get("content_hash") or it.get("h") or ""),
                            "category": str(it.get("category") or it.get("c") or ""),
                        }
                    )
            if out:
                return out
        except Exception:
            pass

    # 3. Fallback: extract all Workshop URLs or 6-15 digit Workshop IDs
    found_ids: list[str] = []
    seen: set[str] = set()
    for m_url, m_bare in re.findall(r"(?:id=|/filedetails/\?id=)(\d{5,15})|\b(\d{6,15})\b", text):
        wid = m_url or m_bare
        if wid and wid not in seen:
            seen.add(wid)
            found_ids.append(wid)
    return [
        {
            "mod_key": f"workshop/{wid}.vpk",
            "workshop_id": wid,
            "title": f"Workshop #{wid}",
            "content_hash": "",
            "category": "",
        }
        for wid in found_ids
    ]


def diff_friend_list(
    friend_items: list[dict[str, str]],
    local_mods_by_key: dict[str, dict[str, Any]],
    local_enabled_set: set[str],
) -> dict[str, Any]:
    """Compare a friend's mod list against the local library and active state."""
    by_ws = {m["workshop_id"]: m for m in local_mods_by_key.values() if m["workshop_id"]}
    by_hash = {
        m["content_hash"][:12]: m
        for m in local_mods_by_key.values()
        if m.get("content_hash")
    }

    common_enabled: list[dict[str, Any]] = []
    common_disabled: list[dict[str, Any]] = []
    missing_local: list[dict[str, Any]] = []
    matched_local_keys: set[str] = set()

    for fi in friend_items:
        local = None
        if fi["mod_key"] and fi["mod_key"] in local_mods_by_key:
            local = local_mods_by_key[fi["mod_key"]]
        elif fi["workshop_id"] and fi["workshop_id"] in by_ws:
            local = by_ws[fi["workshop_id"]]
        elif fi["content_hash"] and fi["content_hash"][:12] in by_hash:
            local = by_hash[fi["content_hash"][:12]]

        if local:
            mk = local["mod_key"]
            matched_local_keys.add(mk)
            entry = {
                "mod_key": mk,
                "title": local["display_title"],
                "workshop_id": local["workshop_id"],
                "category": local["category"],
                "url": (
                    f"https://steamcommunity.com/sharedfiles/filedetails/?id={local['workshop_id']}"
                    if local["workshop_id"]
                    else ""
                ),
            }
            if mk in local_enabled_set:
                common_enabled.append(entry)
            else:
                common_disabled.append(entry)
        else:
            wid = fi["workshop_id"]
            missing_local.append(
                {
                    "mod_key": fi["mod_key"],
                    "title": fi["title"] or fi["mod_key"] or f"Workshop #{wid}",
                    "workshop_id": wid,
                    "category": fi["category"],
                    "url": (
                        f"https://steamcommunity.com/sharedfiles/filedetails/?id={wid}"
                        if wid
                        else ""
                    ),
                }
            )

    extra_local_enabled = [
        {
            "mod_key": mk,
            "title": local_mods_by_key[mk]["display_title"],
            "workshop_id": local_mods_by_key[mk]["workshop_id"],
            "category": local_mods_by_key[mk]["category"],
        }
        for mk in sorted(local_enabled_set - matched_local_keys)
        if mk in local_mods_by_key
    ]

    return {
        "common_enabled": common_enabled,
        "common_disabled": common_disabled,
        "missing_local": missing_local,
        "extra_local_enabled": extra_local_enabled,
        "matched_order": [
            e["mod_key"] for e in (common_enabled + common_disabled)
        ],
    }


def has_versus_snapshot(db: Database) -> bool:
    return db.get_profile(VERSUS_SNAPSHOT_ID) is not None
