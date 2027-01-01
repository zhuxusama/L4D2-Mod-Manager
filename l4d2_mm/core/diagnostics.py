"""Mod library health diagnostics:
- Orphan addonlist.txt entries
- Cross-source duplicate VPK detection (via structural VPK content hash)
- Corrupt/unreadable VPK reports
- Gameplay script & sv_consistency risk audit
- Disk usage breakdown & largest VPK leaderboard
"""

from __future__ import annotations

from collections import defaultdict
from typing import Any


def run_diagnostics(
    mods: list[dict[str, Any]],
    addonlist_entries: list[dict[str, Any]],
    enabled_set: set[str],
) -> dict[str, Any]:
    mods_by_key = {m["mod_key"]: m for m in mods}

    # 1. Orphan entries in addonlist.txt (referenced in file, missing on disk)
    orphans = [
        {
            "mod_key": e["mod_key"],
            "raw_key": e["raw_key"],
            "enabled": e["enabled"],
        }
        for e in addonlist_entries
        if e["mod_key"] not in mods_by_key
    ]

    # 2. Cross-source / exact structural duplicates
    hash_groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for m in mods:
        h = m.get("content_hash") or ""
        if h and m["parse_status"] == "ok" and m["entry_count"] > 0:
            hash_groups[h].append(m)

    duplicates: list[dict[str, Any]] = []
    reclaimable_bytes = 0
    for h, group in hash_groups.items():
        if len(group) < 2:
            continue
        group_sorted = sorted(
            group,
            key=lambda x: (0 if x["source"] == "workshop" else 1, x["filename"].lower()),
        )
        wasted = sum(x["file_size"] for x in group_sorted[1:])
        reclaimable_bytes += wasted
        duplicates.append(
            {
                "content_hash": h[:12],
                "reclaimable_bytes": wasted,
                "items": [
                    {
                        "mod_key": x["mod_key"],
                        "display_title": x["display_title"],
                        "filename": x["filename"],
                        "source": x["source"],
                        "storage_location": x["storage_location"],
                        "file_size": x["file_size"],
                        "enabled": x["mod_key"] in enabled_set,
                    }
                    for x in group_sorted
                ],
            }
        )
    duplicates.sort(key=lambda d: -d["reclaimable_bytes"])

    # 3. Corrupt VPKs
    corrupt = [
        {
            "mod_key": m["mod_key"],
            "filename": m["filename"],
            "abs_path": m["abs_path"],
            "file_size": m["file_size"],
            "parse_error": m["parse_error"],
        }
        for m in mods
        if m["parse_status"] != "ok"
    ]

    # 4. Script / consistency risks (vscripts, weapon scripts, talkers)
    script_risks = [
        {
            "mod_key": m["mod_key"],
            "display_title": m["display_title"],
            "category": m["category"],
            "enabled": m["mod_key"] in enabled_set,
            "flags": m["script_flags"],
            "safe_for_versus": m["safe_for_versus"],
        }
        for m in mods
        if m["has_vscript"] or m["has_weapon_script"] or m["script_flags"]
    ]
    script_risks.sort(key=lambda x: (0 if x["enabled"] else 1, x["display_title"].lower()))

    # 5. Disk usage stats & TOP 25 largest VPKs
    total_bytes = sum(m["file_size"] for m in mods)
    active_bytes = sum(m["file_size"] for m in mods if m["storage_location"] == "active")
    vault_bytes = sum(m["file_size"] for m in mods if m["storage_location"] == "vault")
    by_category: dict[str, dict[str, int]] = defaultdict(lambda: {"count": 0, "bytes": 0})
    for m in mods:
        c = by_category[m["category"]]
        c["count"] += 1
        c["bytes"] += m["file_size"]

    largest = sorted(mods, key=lambda m: -m["file_size"])[:25]
    top_disk = [
        {
            "mod_key": m["mod_key"],
            "display_title": m["display_title"],
            "filename": m["filename"],
            "category": m["category"],
            "source": m["source"],
            "storage_location": m["storage_location"],
            "enabled": m["mod_key"] in enabled_set,
            "file_size": m["file_size"],
        }
        for m in largest
    ]

    return {
        "summary": {
            "total_mods": len(mods),
            "enabled_mods": len(enabled_set),
            "total_bytes": total_bytes,
            "active_bytes": active_bytes,
            "vault_bytes": vault_bytes,
            "orphan_count": len(orphans),
            "duplicate_groups": len(duplicates),
            "reclaimable_bytes": reclaimable_bytes,
            "corrupt_count": len(corrupt),
            "script_risk_count": len(script_risks),
            "enabled_script_risk_count": sum(1 for s in script_risks if s["enabled"]),
        },
        "orphans": orphans,
        "duplicates": duplicates,
        "corrupt": corrupt,
        "script_risks": script_risks,
        "by_category": dict(by_category),
        "top_disk": top_disk,
    }
