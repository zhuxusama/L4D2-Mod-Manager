"""Official Left 4 Dead 2 Slot Roster & Multi-Slot Matcher.

Maps each VPK mod to one or more deterministic Valve game slots (8 Survivors,
9 Infected, ~30 Weapons/Melees, 8 Items, plus System slots like UI/Sprays/Maps).
Also infers a human-readable slot label for any contested file path in conflicts.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from l4d2_mm.config import RULES_DIR


class SlotRegistry:
    """Official L4D2 slots + user-defined custom slots."""

    def __init__(self, rules_path: Path | None = None) -> None:
        self.rules_path = rules_path or (RULES_DIR / "slots.json")
        data = json.loads(self.rules_path.read_text(encoding="utf-8"))
        self.groups: list[dict[str, Any]] = data.get("groups", [])
        self.official_slots: list[dict[str, Any]] = data.get("slots", [])
        self.slot_by_id: dict[str, dict[str, Any]] = {s["id"]: s for s in self.official_slots}
        self._entity_slots: list[dict[str, Any]] = [
            s for s in self.official_slots if s["group"] in ("survivors", "infected", "weapons", "items")
        ]

    def match_mod_slots(
        self,
        entry_paths: list[str],
        category: str,
        is_map: bool,
    ) -> tuple[list[str], str]:
        """Return (slot_ids, slot_role_tag) for a mod from its internal VPK file paths.

        *slot_role_tag* distinguishes e.g. '模型' vs '头像HUD' vs '语音' inside survivor slots.
        """
        if is_map or category == "maps":
            return ["maps"], "地图"

        # Detect Sprays first (very common in L4D2 Workshop)
        has_spray = any(
            p == "scripts/sprays_manifest.txt" or p.startswith("materials/vgui/logos/")
            for p in entry_paths
        )

        matched: list[str] = []
        matched_set: set[str] = set()
        has_model = False
        has_vgui = False
        has_sound = False

        for p in entry_paths:
            if p in ("addoninfo.txt", "addonimage.jpg", "addonimage.vtf"):
                continue
            if p.endswith(".mdl"):
                has_model = True
            elif p.startswith(("materials/vgui/", "resource/ui/")):
                has_vgui = True
            elif p.startswith("sound/"):
                has_sound = True

            for slot in self._entity_slots:
                sid = slot["id"]
                if sid in matched_set:
                    continue
                for pat in slot["patterns"]:
                    if pat in p:
                        matched.append(sid)
                        matched_set.add(sid)
                        break

        if matched:
            if has_model:
                role = "模型"
            elif has_sound and not has_vgui:
                role = "语音/音效"
            elif has_vgui:
                role = "头像/HUD"
            else:
                role = "贴图/部件"
            return matched, role

        # No specific survivor/weapon/infected matched -> system slot
        if has_spray:
            return ["sprays"], "喷漆"

        sys_map = {
            "ui": ("ui", "界面"),
            "audio": ("audio", "音效"),
            "scripts": ("scripts", "脚本"),
            "textures": ("textures", "材质"),
            "props": ("props", "道具"),
            "maps": ("maps", "地图"),
        }
        if category in sys_map:
            sid, role = sys_map[category]
            return [sid], role

        # Fallback heuristics from paths
        if any(p.startswith(("resource/ui/", "materials/vgui/", "materials/hud/")) for p in entry_paths):
            return ["ui"], "界面"
        if any(p.startswith(("scripts/vscripts/", "modes/", "scripts/weapon_")) for p in entry_paths):
            return ["scripts"], "脚本"
        if any(p.startswith("sound/") for p in entry_paths):
            return ["audio"], "音效"
        if any(p.startswith("models/props") for p in entry_paths):
            return ["props"], "道具"
        if any(p.startswith(("materials/", "particles/")) for p in entry_paths):
            return ["textures"], "材质"
        return ["other"], "其他"

    def describe_paths_label(self, paths: list[str]) -> str:
        """Infer a clean human-readable Chinese conflict group title from contested file paths."""
        hit_slots: list[str] = []
        seen: set[str] = set()
        for p in paths:
            low = p.lower()
            for slot in self._entity_slots:
                sid = slot["id"]
                if sid in seen:
                    continue
                if any(pat in low for pat in slot["patterns"]):
                    seen.add(sid)
                    hit_slots.append(f"{slot['name']} ({slot['cn']})")
                    break

        if len(hit_slots) == 1:
            return f"争抢槽位：{hit_slots[0]}"
        if 2 <= len(hit_slots) <= 3:
            return f"争抢槽位：{' / '.join(hit_slots)}"
        if len(hit_slots) > 3:
            return f"多角色/武器合集冲突（涉及 {len(hit_slots)} 个槽位）"

        if any("sprays_manifest" in p or "vgui/logos" in p for p in paths):
            return "争抢槽位：喷漆清单 (Sprays)"
        if any(p.startswith(("materials/vgui/", "resource/ui/", "materials/hud/")) for p in paths):
            return "争抢槽位：UI / HUD 界面"
        if any(p.startswith("sound/") for p in paths):
            return "争抢槽位：音效 / 背景音乐"
        if any(p.startswith(("scripts/vscripts/", "scripts/weapon_", "modes/")) for p in paths):
            return "争抢槽位：游戏脚本与数值"
        if any(p.startswith(("materials/effects/", "particles/", "materials/skybox/")) for p in paths):
            return "争抢槽位：光影与粒子特效"
        if any(p.startswith("materials/") for p in paths):
            return "争抢槽位：模型 / 环境贴图"
        return "共享资源文件冲突"
