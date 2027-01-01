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

    def summarize_mod_effects(self, entry_paths: list[str], map_chapters: list[dict[str, Any]] | None = None) -> list[str]:
        """Generate crisp human-readable Chinese labels describing what a VPK actually modifies
        in Left 4 Dead 2, so users immediately know what even an unnamed/deleted mod does."""
        effects: list[str] = []

        def add(label: str) -> None:
            if label not in effects:
                effects.append(label)

        bsp_count = 0
        has_surv_mdl = False
        has_arms_mdl = False
        has_weapon_mdl = False
        has_inf_mdl = False
        has_vgui_portrait = False
        has_loading_bg = False
        has_spinner = False
        has_mainmenu = False
        has_spray = False
        has_hud = False
        has_crosshair = False
        has_tank_bgm = False
        has_music = False
        has_voice = False
        has_weapon_sfx = False
        has_vscript = False
        has_weapon_script = False
        has_skybox = False
        has_fx = False
        has_vehicle = False
        has_props = False

        for raw_p in entry_paths:
            p = raw_p.lower()
            if p in ("addoninfo.txt", "addonimage.jpg", "addonimage.vtf"):
                continue

            if p.startswith("maps/") and p.endswith(".bsp"):
                bsp_count += 1
            elif p.startswith("models/survivors/") and p.endswith(".mdl"):
                has_surv_mdl = True
            elif ("v_arms_" in p or "models/weapons/arms/" in p) and p.endswith(".mdl"):
                has_arms_mdl = True
            elif p.startswith(("models/weapons/", "models/v_models/", "models/w_models/")) and p.endswith(".mdl"):
                has_weapon_mdl = True
            elif p.startswith("models/infected/") and p.endswith(".mdl"):
                has_inf_mdl = True
            elif p.startswith("models/props_vehicles/"):
                has_vehicle = True
            elif p.startswith("models/props"):
                has_props = True

            if "transitionstatssurvivor" in p or "loading_background" in p or "loadingscreen" in p:
                has_loading_bg = True
            elif "l4d_spinner" in p or "spinner" in p:
                has_spinner = True
            elif "mainmenu" in p or "background0" in p or p.startswith("media/l4d2_background"):
                has_mainmenu = True
            elif p == "scripts/sprays_manifest.txt" or p.startswith("materials/vgui/logos/"):
                has_spray = True
            elif "crosshair" in p:
                has_crosshair = True
            elif p.startswith("materials/vgui/") and any(k in p for k in ("s_panel_", "select_", "hud_icon_")):
                has_vgui_portrait = True
            elif p.startswith(("resource/ui/", "scripts/hudlayout")):
                has_hud = True

            if p.startswith("sound/music/tank"):
                has_tank_bgm = True
            elif p.startswith("sound/music/"):
                has_music = True
            elif p.startswith("sound/player/survivor/voice/"):
                has_voice = True
            elif p.startswith("sound/weapons/"):
                has_weapon_sfx = True

            if p.startswith(("scripts/vscripts/", "modes/")):
                has_vscript = True
            elif p.startswith("scripts/weapon_") and p.endswith(".txt"):
                has_weapon_script = True

            if p.startswith(("materials/skybox/", "materials/correction/")):
                has_skybox = True
            elif p.startswith(("particles/", "materials/effects/", "materials/decals/", "materials/particle/")):
                has_fx = True

        if bsp_count > 0 or (map_chapters and len(map_chapters) > 0):
            cnt = len(map_chapters) if map_chapters else bsp_count
            add(f"自定义战役地图 ({cnt}关)" if cnt > 1 else "自定义地图")
        if has_surv_mdl:
            add("角色外观模型")
        if has_arms_mdl:
            add("第一人称手臂")
        if has_vgui_portrait:
            add("角色头像/立绘")
        if has_weapon_mdl:
            add("武器外观模型")
        if has_inf_mdl:
            add("感染者外观模型")
        if has_loading_bg:
            add("过关结算/加载背景")
        if has_spinner:
            add("加载转圈图标")
        if has_mainmenu:
            add("主菜单背景")
        if has_spray:
            add("自定义喷漆")
        if has_crosshair:
            add("准星样式")
        if has_hud and not has_loading_bg:
            add("HUD 界面布局")
        if has_tank_bgm:
            add("坦克 BGM")
        elif has_music:
            add("背景音乐")
        if has_voice:
            add("角色语音")
        if has_weapon_sfx:
            add("武器音效")
        if has_vscript:
            add("VScript 玩法脚本")
        if has_weapon_script:
            add("武器数值脚本")
        if has_skybox:
            add("天空盒/色调")
        if has_fx:
            add("粒子/光影特效")
        if has_vehicle:
            add("载具/救援车")
        elif has_props:
            add("场景道具")

        if not effects:
            if any(p.startswith("materials/vgui/") for p in entry_paths):
                add("界面贴图/图标")
            elif any(p.startswith("materials/models/") for p in entry_paths):
                add("模型贴图重绘")
            elif any(p.startswith("materials/") for p in entry_paths):
                add("材质贴图替换")
            elif any(p.startswith("sound/") for p in entry_paths):
                add("游戏音效替换")
            elif any(p.startswith("resource/") for p in entry_paths):
                add("字体/界面文本")
            elif len(entry_paths) == 0:
                add("空包/占位包")
            else:
                add("通用资源包")

        return effects[:4]
