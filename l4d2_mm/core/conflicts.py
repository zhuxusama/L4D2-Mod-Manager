"""In-memory inverted-index file conflict detector for L4D2 mods.

Respects Left 4 Dead 2's load order semantics:
- Earlier entries (smaller index / higher up in addonlist.txt) WIN conflicts
  and override files from mods listed below them.
"""

from __future__ import annotations

from collections import defaultdict
from typing import Any

IGNORED_CONFLICT_PATHS: frozenset[str] = frozenset(
    {
        "addoninfo.txt",
        "addonimage.jpg",
        "addonimage.vtf",
        "addonimage.png",
        "readme.txt",
        "readme.md",
        "license.txt",
        "thumbs.db",
        ".ds_store",
        "desktop.ini",
    }
)


def _classify_file_severity(path: str) -> str:
    if path.startswith(("scripts/vscripts/", "scripts/weapon_", "modes/", "maps/", "missions/")):
        return "high"
    if path.startswith("models/"):
        return "high"
    if path.startswith(("materials/", "sound/", "particles/")):
        return "medium"
    return "low"


def detect_conflicts(
    enabled_order: list[str],
    mod_entries_map: dict[str, list[str]],
    max_files_per_pair: int = 300,
) -> dict[str, Any]:
    """Compute exact file-level conflicts across enabled mods.

    Args:
        enabled_order: Ordered list of enabled mod_keys (index 0 = highest priority).
        mod_entries_map: Mapping of mod_key -> list of normalized lowercase VPK paths.
        max_files_per_pair: Cap detailed file paths returned per pair to keep payload snappy.

    Returns:
        Structured report containing summary metrics, per-mod stats, and pairwise overrides.
    """
    rank = {mod_key: idx for idx, mod_key in enumerate(enabled_order)}
    inverted: dict[str, list[str]] = defaultdict(list)

    for mod_key in enabled_order:
        paths = mod_entries_map.get(mod_key)
        if not paths:
            continue
        seen_in_mod: set[str] = set()
        for raw_p in paths:
            p = raw_p.lower()
            if p in IGNORED_CONFLICT_PATHS or p in seen_in_mod:
                continue
            seen_in_mod.add(p)
            inverted[p].append(mod_key)

    pair_files: dict[tuple[str, str], list[str]] = defaultdict(list)
    mod_wins: dict[str, set[str]] = defaultdict(set)
    mod_loses: dict[str, set[str]] = defaultdict(set)
    mod_partners: dict[str, set[str]] = defaultdict(set)
    conflicting_files_total = 0

    for entry_path, owners in inverted.items():
        if len(owners) < 2:
            continue
        conflicting_files_total += 1
        # Owners are already ordered by enabled_order (winner = owners[0])
        winner = owners[0]
        for loser in owners[1:]:
            pair_files[(winner, loser)].append(entry_path)
            mod_wins[winner].add(entry_path)
            mod_loses[loser].add(entry_path)
            mod_partners[winner].add(loser)
            mod_partners[loser].add(winner)

    severity_rank = {"high": 3, "medium": 2, "low": 1}
    pairs_out: list[dict[str, Any]] = []
    for (winner, loser), files in pair_files.items():
        files_sorted = sorted(files)
        sev = max((_classify_file_severity(f) for f in files_sorted), key=lambda s: severity_rank[s])
        pairs_out.append(
            {
                "winner": winner,
                "loser": loser,
                "winner_rank": rank.get(winner, 0),
                "loser_rank": rank.get(loser, 0),
                "file_count": len(files_sorted),
                "severity": sev,
                "files": files_sorted[:max_files_per_pair],
                "truncated": len(files_sorted) > max_files_per_pair,
            }
        )

    pairs_out.sort(key=lambda item: (-severity_rank[item["severity"]], -item["file_count"], item["winner_rank"]))

    conflicting_mods = sorted(set(mod_partners.keys()), key=lambda k: rank.get(k, 999999))
    mod_summary: dict[str, dict[str, Any]] = {}
    for mk in conflicting_mods:
        wins = len(mod_wins.get(mk, set()))
        loses = len(mod_loses.get(mk, set()))
        mod_summary[mk] = {
            "wins_files": wins,
            "loses_files": loses,
            "total_files": len(mod_wins.get(mk, set()) | mod_loses.get(mk, set())),
            "partners": sorted(mod_partners[mk], key=lambda k: rank.get(k, 999999)),
        }

    return {
        "conflicting_file_count": conflicting_files_total,
        "conflicting_mod_count": len(conflicting_mods),
        "pair_count": len(pairs_out),
        "mod_summary": mod_summary,
        "pairs": pairs_out,
    }
