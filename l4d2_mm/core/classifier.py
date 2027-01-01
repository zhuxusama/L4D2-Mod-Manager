"""Rule-driven mod auto-classifier and multi-part map bundle detector."""

from __future__ import annotations

from collections import Counter
import json
from pathlib import Path
import re
from typing import Any

from l4d2_mm.config import RULES_DIR, get_data_dir

_PART_PATTERNS = [
    re.compile(r"[\s._\-\(\[\{]*(?:part|pt|vol|disc|pack|p)[\s._\-]*0*(\d+)[\)\]\}]*$", re.IGNORECASE),
    re.compile(r"[\s._\-]*(?:第\s*[0-9一二三四五六七八九十]+\s*(?:部分|卷|包|章)|[上中下]篇?)$"),
    re.compile(r"[\s._\-]*[\(\[]\s*\d+\s*(?:/|of)\s*\d+\s*[\)\]]$", re.IGNORECASE),
    re.compile(r"[\s._\-]+0*([1-9])$"),
]

_NON_ALNUM_RE = re.compile(r"[\s_\-\.\(\)\[\]]+")


class ModClassifier:
    """Classify L4D2 VPK mods from internal file paths and addoninfo.txt fields."""

    def __init__(self, rules_path: Path | None = None) -> None:
        self.rules_path = rules_path or (RULES_DIR / "categories.json")
        self.custom_rules_path = get_data_dir() / "custom_categories.json"
        self.categories: list[dict[str, Any]] = []
        self.path_rules: list[dict[str, Any]] = []
        self.reload()

    def reload(self) -> None:
        src = self.custom_rules_path if self.custom_rules_path.is_file() else self.rules_path
        data = json.loads(src.read_text(encoding="utf-8"))
        self.categories = data.get("categories", [])
        self.path_rules = data.get("path_rules", [])

    def get_category_schema(self) -> list[dict[str, Any]]:
        return self.categories

    def classify(
        self,
        entry_paths: list[str],
        addoninfo: dict[str, str],
        has_missions: bool = False,
    ) -> dict[str, Any]:
        """Return classification and risk flags for a mod."""
        has_bsp = any(p.startswith("maps/") and p.endswith(".bsp") for p in entry_paths)
        has_mission_txt = has_missions or any(
            p.startswith("missions/") and p.endswith(".txt") for p in entry_paths
        )
        info_is_campaign = addoninfo.get("addoncontent_campaign", "0") == "1"
        info_is_map = addoninfo.get("addoncontent_map", "0") == "1"
        info_is_survival = addoninfo.get("addoncontent_survival", "0") == "1"

        is_map = has_bsp or has_mission_txt or info_is_campaign or info_is_map

        # Detect gameplay / script flags for health check & versus safety warnings
        script_flags: list[str] = []
        has_vscript = False
        has_weapon_script = False
        for p in entry_paths:
            if p.startswith("scripts/vscripts/") or p.startswith("modes/"):
                has_vscript = True
            elif p.startswith("scripts/weapon_") and p.endswith(".txt"):
                has_weapon_script = True
            elif p.startswith("scripts/talker/"):
                if "talker" not in script_flags:
                    script_flags.append("talker")
            elif p == "scripts/melee/melee_manifest.txt" or p.startswith("scripts/melee/"):
                has_weapon_script = True

        if has_vscript:
            script_flags.append("vscript")
        if has_weapon_script:
            script_flags.append("weapon_script")

        # 1. Maps take highest priority
        if is_map:
            sub = "survival" if (info_is_survival and not info_is_campaign and not has_mission_txt) else "campaign"
            return {
                "category": "maps",
                "subcategory": sub,
                "is_map": True,
                "has_vscript": has_vscript,
                "has_weapon_script": has_weapon_script,
                "script_flags": script_flags,
            }

        # 2. Match explicit path rules (weighted by matching files)
        hit_counts: Counter[tuple[str, str]] = Counter()
        for p in entry_paths:
            # Skip non-asset metadata files
            if p in ("addoninfo.txt", "addonimage.jpg", "addonimage.vtf"):
                continue
            for rule in self.path_rules:
                for pat in rule["patterns"]:
                    if pat in p:
                        hit_counts[(rule["category"], rule["subcategory"])] += 1
                        break

        if hit_counts:
            # Group by category first; prefer survivors/infected/weapons over generic props/textures
            cat_totals: Counter[str] = Counter()
            for (cat, _sub), cnt in hit_counts.items():
                cat_totals[cat] += cnt
            priority = {"survivors": 5, "infected": 4, "weapons": 4, "props": 2, "textures": 1}
            best_cat = max(
                cat_totals.keys(),
                key=lambda c: (cat_totals[c] * priority.get(c, 1), priority.get(c, 1)),
            )
            sub_hits = {sub: cnt for (cat, sub), cnt in hit_counts.items() if cat == best_cat}
            if len(sub_hits) >= 3 and best_cat == "survivors":
                best_sub = "common_survivor"
            elif len(sub_hits) >= 3 and best_cat == "infected":
                best_sub = "common_infected"
            else:
                best_sub = max(sub_hits.items(), key=lambda kv: kv[1])[0]
            return {
                "category": best_cat,
                "subcategory": best_sub,
                "is_map": False,
                "has_vscript": has_vscript,
                "has_weapon_script": has_weapon_script,
                "script_flags": script_flags,
            }

        # 3. Structural directory heuristics
        has_sound = any(p.startswith("sound/") for p in entry_paths)
        has_models = any(p.startswith("models/") for p in entry_paths)
        has_materials = any(p.startswith("materials/") for p in entry_paths)
        has_ui = any(
            p.startswith(("resource/ui/", "materials/vgui/", "materials/hud/", "scripts/hudlayout"))
            for p in entry_paths
        )
        has_fonts = any(
            p.startswith(("resource/",)) and p.endswith((".ttf", ".otf", ".res", ".txt"))
            for p in entry_paths
        )

        if has_vscript:
            return _pack("scripts", "vscript", has_vscript, has_weapon_script, script_flags)
        if has_weapon_script and not has_models:
            return _pack("scripts", "weapon_script", has_vscript, has_weapon_script, script_flags)
        if "talker" in script_flags and not has_models:
            return _pack("scripts", "talker", has_vscript, has_weapon_script, script_flags)

        if has_ui:
            sub = "hud" if any("hud" in p for p in entry_paths) else "vgui"
            return _pack("ui", sub, has_vscript, has_weapon_script, script_flags)

        if has_sound and not has_models and not has_materials:
            if any(p.startswith("sound/music/") for p in entry_paths):
                sub = "music"
            elif any(p.startswith("sound/player/survivor/voice/") for p in entry_paths):
                sub = "voice"
            else:
                sub = "sfx"
            return _pack("audio", sub, has_vscript, has_weapon_script, script_flags)

        if any(p.startswith("models/survivors/") for p in entry_paths):
            return _pack("survivors", "common_survivor", has_vscript, has_weapon_script, script_flags)
        if any(p.startswith("models/infected/") for p in entry_paths):
            return _pack("infected", "common_infected", has_vscript, has_weapon_script, script_flags)
        if any(p.startswith(("models/weapons/", "models/v_models/", "models/w_models/")) for p in entry_paths):
            return _pack("weapons", "", has_vscript, has_weapon_script, script_flags)
        if any(p.startswith("models/props") for p in entry_paths):
            return _pack("props", "world_props", has_vscript, has_weapon_script, script_flags)
        if has_materials:
            return _pack("textures", "world", has_vscript, has_weapon_script, script_flags)
        if has_fonts:
            return _pack("ui", "fonts", has_vscript, has_weapon_script, script_flags)
        if has_sound:
            return _pack("audio", "sfx", has_vscript, has_weapon_script, script_flags)

        # 4. Fallback to addoninfo.txt boolean flags
        info_map = [
            ("addoncontent_survivor", "survivors", "common_survivor"),
            ("addoncontent_weapon", "weapons", ""),
            ("addoncontent_bossinfected", "infected", "common_infected"),
            ("addoncontent_commoninfected", "infected", "common_infected"),
            ("addoncontent_sound", "audio", "sfx"),
            ("addoncontent_music", "audio", "music"),
            ("addoncontent_script", "scripts", "vscript"),
            ("addoncontent_prop", "props", "world_props"),
        ]
        for field, cat, sub in info_map:
            if addoninfo.get(field, "0") == "1":
                return _pack(cat, sub, has_vscript, has_weapon_script, script_flags)

        return _pack("other", "", has_vscript, has_weapon_script, script_flags)


def _pack(
    category: str,
    subcategory: str,
    has_vscript: bool,
    has_weapon_script: bool,
    script_flags: list[str],
) -> dict[str, Any]:
    return {
        "category": category,
        "subcategory": subcategory,
        "is_map": False,
        "has_vscript": has_vscript,
        "has_weapon_script": has_weapon_script,
        "script_flags": script_flags,
    }


def extract_multipart_stem(name: str) -> str | None:
    """If *name* looks like a multi-part mod/map (e.g. 'Yama Part 1', 'map_pt2', 'Dark Carnival (1/3)'),
    return the normalized base group key; otherwise return None."""
    cleaned = name.strip()
    if cleaned.lower().endswith(".vpk"):
        cleaned = cleaned[:-4]
    matched = False
    base = cleaned
    for pat in _PART_PATTERNS:
        m = pat.search(base)
        if m:
            candidate = base[: m.start()].strip()
            if len(candidate) >= 2:
                base = candidate
                matched = True
                break
    if not matched:
        return None
    norm = _NON_ALNUM_RE.sub(" ", base).strip().lower()
    return f"bundle:{norm}" if len(norm) >= 2 else None
