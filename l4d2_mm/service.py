"""High-level orchestration service combining all core modules (GUI-agnostic)."""

from __future__ import annotations

from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
import threading
import time
from typing import Any

from l4d2_mm import __version__
from l4d2_mm.config import (
    default_vault_dir,
    detect_l4d2_installations,
    get_backups_dir,
    get_db_path,
    get_slot_icons_dir,
    get_thumbs_dir,
    normalize_l4d2_dir,
)
from l4d2_mm.core.addonlist import AddonListManager, canonical_mod_key
from l4d2_mm.core.classifier import ModClassifier
from l4d2_mm.core.conflicts import detect_conflicts
from l4d2_mm.core.diagnostics import run_diagnostics
from l4d2_mm.core.launcher import (
    import_mod_files,
    launch_l4d2,
    open_external_url,
    open_in_explorer,
    open_with_external_tool,
)
from l4d2_mm.core.profiles import (
    VERSUS_SNAPSHOT_ID,
    compute_scoped_apply,
    create_profile_id,
    diff_friend_list,
    export_friend_share_bundle,
    export_profile_json,
    has_versus_snapshot,
    parse_friend_share_input,
    parse_imported_profile_json,
)
from l4d2_mm.core.scanner import ModScanner
from l4d2_mm.core.slot_icons import save_custom_slot_icon, sync_official_slot_icons
from l4d2_mm.core.slots import SlotRegistry
from l4d2_mm.core.vault import VaultManager, is_l4d2_running
from l4d2_mm.core.vdf_parser import decode_text_bytes
from l4d2_mm.core.vpk_reader import VPKArchive
from l4d2_mm.core.workshop import (
    assemble_collection_payload,
    download_preview_thumbnail,
    download_workshop_vpk,
    extract_workshop_id,
    fetch_collection_details,
    fetch_collection_manifest,
    fetch_published_file_details,
    lookup_workshop_item,
)
from l4d2_mm.db import Database


class ModManagerService:
    """Facade coordinating DB, VPK scanning, addonlist, vault, conflicts, profiles, and tools."""

    def __init__(
        self,
        db_path: Path | None = None,
        thumbs_dir: Path | None = None,
        backups_dir: Path | None = None,
        slot_icons_dir: Path | None = None,
    ) -> None:
        self.db_path = db_path or get_db_path()
        self.thumbs_dir = thumbs_dir or get_thumbs_dir()
        self.backups_dir = backups_dir or get_backups_dir()
        self.slot_icons_dir = slot_icons_dir or get_slot_icons_dir()
        self.db = Database(self.db_path)
        self.classifier = ModClassifier()
        self.slots = SlotRegistry()
        self.scanner = ModScanner(self.db, self.classifier, self.thumbs_dir)
        self._dl_lock = threading.Lock()
        self._dl_cancel = threading.Event()
        self._dl_state: dict[str, Any] = {
            "running": False,
            "cancelled": False,
            "total": 0,
            "completed": 0,
            "failed": 0,
            "total_bytes": 0,
            "downloaded_bytes": 0,
            "started_at": 0.0,
            "finished_at": 0.0,
            "auto_enable": False,
            "items": [],
            "needs_refresh": False,
        }

    def close(self) -> None:
        self.db.close()

    # ------------------------------------------------------------------
    # Configuration & Bootstrap
    # ------------------------------------------------------------------
    def _ensure_paths(self) -> tuple[Path | None, Path | None]:
        settings = self.db.get_settings()
        raw_dir = (settings.get("l4d2_dir") or "").strip()
        if not raw_dir:
            detected = detect_l4d2_installations()
            if detected:
                raw_dir = detected[0]["l4d2_dir"]
                vault_path = str(default_vault_dir(raw_dir))
                self.db.set_settings({"l4d2_dir": raw_dir, "vault_dir": vault_path})
                return Path(raw_dir), Path(vault_path)
            return None, None

        l4d2_path = normalize_l4d2_dir(raw_dir)
        vault_raw = (settings.get("vault_dir") or "").strip()
        vault_path = Path(vault_raw) if vault_raw else default_vault_dir(l4d2_path)
        return l4d2_path, vault_path

    def _addonlist(self) -> AddonListManager:
        l4d2_dir, _ = self._ensure_paths()
        if not l4d2_dir:
            raise ValueError("尚未配置 Left 4 Dead 2 游戏目录，请先在设置中选择路径。")
        return AddonListManager(l4d2_dir, self.backups_dir)

    def _vault(self) -> VaultManager:
        l4d2_dir, vault_dir = self._ensure_paths()
        if not l4d2_dir or not vault_dir:
            raise ValueError("尚未配置 Left 4 Dead 2 游戏目录或隔离仓库路径。")
        return VaultManager(l4d2_dir, vault_dir)

    def bootstrap(self) -> dict[str, Any]:
        detected = detect_l4d2_installations()
        l4d2_dir, _ = self._ensure_paths()
        settings = self.db.get_settings()
        addonlist_locked = False
        backups_count = 0
        if l4d2_dir and l4d2_dir.is_dir():
            alm = AddonListManager(l4d2_dir, self.backups_dir)
            addonlist_locked = alm.is_locked()
            backups_count = len(alm.list_backups())

        return {
            "app_version": __version__,
            "settings": settings,
            "detected_installations": detected,
            "categories": self.classifier.get_category_schema(),
            "game_running": is_l4d2_running(),
            "addonlist_locked": addonlist_locked,
            "versus_active": has_versus_snapshot(self.db),
            "backups_count": backups_count,
            "configured": bool(l4d2_dir and l4d2_dir.is_dir()),
        }

    def update_settings(self, patch: dict[str, Any]) -> dict[str, Any]:
        cleaned = dict(patch)
        if "l4d2_dir" in cleaned and cleaned["l4d2_dir"]:
            resolved = normalize_l4d2_dir(cleaned["l4d2_dir"])
            if not resolved.is_dir():
                raise ValueError(f"游戏目录不存在: {resolved}")
            cleaned["l4d2_dir"] = str(resolved)
            if not cleaned.get("vault_dir") and not self.db.get_setting("vault_dir"):
                cleaned["vault_dir"] = str(default_vault_dir(resolved))

        settings = self.db.set_settings(cleaned)
        if "lock_addonlist_readonly" in cleaned:
            l4d2_dir, _ = self._ensure_paths()
            if l4d2_dir and l4d2_dir.is_dir():
                alm = AddonListManager(l4d2_dir, self.backups_dir)
                if alm.path.is_file():
                    alm.set_locked(bool(cleaned["lock_addonlist_readonly"]))
        return {
            "settings": settings,
            "state": self.get_full_state(),
        }

    # ------------------------------------------------------------------
    # Scanning & Full State Assembly
    # ------------------------------------------------------------------
    def scan_mods(self, force: bool = False) -> dict[str, Any]:
        l4d2_dir, vault_dir = self._ensure_paths()
        if not l4d2_dir or not l4d2_dir.is_dir():
            raise ValueError("请先在设置中指定有效的 Left 4 Dead 2 游戏目录。")
        stats = self.scanner.scan(l4d2_dir, vault_dir, force=force)
        return {
            "scan_stats": stats,
            "state": self.get_full_state(),
        }

    def get_full_state(self) -> dict[str, Any]:
        l4d2_dir, _vault_dir = self._ensure_paths()
        settings = self.db.get_settings()
        mods = self.db.list_mods_joined()

        state_map: dict[str, bool] = {}
        order_list: list[str] = []
        addonlist_locked = False
        backups_count = 0

        if l4d2_dir and l4d2_dir.is_dir():
            alm = AddonListManager(l4d2_dir, self.backups_dir)
            state_map, order_list = alm.read_state_map()
            addonlist_locked = alm.is_locked()
            backups_count = len(alm.list_backups())

        order_rank = {k: i for i, k in enumerate(order_list)}

        # Compute effective enabled status and bundle groups
        bundle_members: dict[str, list[str]] = defaultdict(list)
        for m in mods:
            b = m["effective_bundle"]
            if b:
                bundle_members[b].append(m["mod_key"])

        enabled_mods: list[dict[str, Any]] = []
        disabled_mods: list[dict[str, Any]] = []

        for m in mods:
            mk = m["mod_key"]
            if m["storage_location"] == "vault":
                is_enabled = False
            else:
                # L4D2 enables unlisted active VPKs by default only after launching;
                # treat explicit "1" as enabled and explicit "0" or absent as disabled?
                # Actually in L4D2, newly added VPKs not yet in addonlist.txt are enabled on launch!
                # Wait: safer & clearer: if key in addonlist, obey it; if absent & active, default True if addonlist exists?
                # Let's check: if addonlist.txt exists and key is missing, it's a brand-new mod (active -> enabled=True on next launch).
                is_enabled = state_map.get(mk, True) if m["storage_location"] == "active" else False

            m["enabled"] = is_enabled
            m["in_addonlist"] = mk in state_map
            m["order_index"] = order_rank.get(mk, 999999)
            m["thumb_url"] = f"/thumbs/{m['thumb_file']}" if m["thumb_file"] else ""
            b = m["effective_bundle"]
            members = bundle_members.get(b, []) if b else []
            m["bundle_size"] = len(members) if len(members) >= 2 else 0
            m["bundle_members"] = members if len(members) >= 2 else []

            if is_enabled:
                enabled_mods.append(m)
            else:
                disabled_mods.append(m)

        enabled_mods.sort(key=lambda x: (x["order_index"], x["display_title"].lower()))
        disabled_mods.sort(key=lambda x: (x["order_index"], x["display_title"].lower()))
        enabled_order = [m["mod_key"] for m in enabled_mods]

        # Normalize compact order indices for enabled mods (0..N-1)
        for idx, m in enumerate(enabled_mods):
            m["priority_rank"] = idx + 1
        for m in disabled_mods:
            m["priority_rank"] = None

        # Conflict detection across enabled mods + multi-slot assignment across all mods
        all_keys = [m["mod_key"] for m in mods]
        all_entries_map = self.db.get_entries_for_mods(all_keys)
        enabled_entries_map = {k: all_entries_map.get(k, []) for k in enabled_order}
        conflicts = detect_conflicts(
            enabled_order,
            enabled_entries_map,
            label_fn=self.slots.describe_paths_label,
        )
        mod_conflict_summary = conflicts["mod_summary"]

        for m in mods:
            m["conflict"] = mod_conflict_summary.get(m["mod_key"])
            mod_paths = all_entries_map.get(m["mod_key"], [])
            auto_slots, role_tag = self.slots.match_mod_slots(
                mod_paths,
                m["category"],
                m["is_map"],
            )
            m["auto_slots"] = auto_slots
            m["slots"] = m["custom_slots"] if m["custom_slots"] else auto_slots
            m["slot_role"] = role_tag
            m["effects"] = self.slots.summarize_mod_effects(mod_paths, m["map_chapters"])
            m["effects_text"] = " · ".join(m["effects"])
            m["has_ws_update"] = bool(
                m["ws_updated_at"] > 0 and m["mtime"] > 0 and (m["ws_updated_at"] - m["mtime"]) > 86400
            )

        # Build enriched Slot Wall cards (official + user custom slots)
        custom_slots = self.db.list_custom_slots()
        slot_defs = list(self.slots.official_slots) + custom_slots
        slot_buckets: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for m in mods:
            for sid in m["slots"]:
                slot_buckets[sid].append(m)

        slots_out: list[dict[str, Any]] = []
        for sdef in slot_defs:
            sid = sdef["id"]
            bucket = slot_buckets.get(sid, [])
            # Sort inside slot: enabled by priority_rank first, then disabled alphabetically
            bucket.sort(
                key=lambda x: (
                    0 if x["enabled"] else 1,
                    x["priority_rank"] if x["priority_rank"] is not None else 999999,
                    x["display_title"].lower(),
                )
            )
            en_list = [x for x in bucket if x["enabled"]]
            cover_mod = next((x for x in en_list if x["thumb_url"]), None) or next(
                (x for x in bucket if x["thumb_url"]), None
            )
            # Determine TRUE file-level conflict inside this slot (never false-alarm non-overlapping mods
            # like "vending machine" vs "bed" in textures, or "character model" vs "character voice"!)
            en_keys_set = {x["mod_key"] for x in en_list}
            conflicting_in_slot = [
                x["mod_key"]
                for x in en_list
                if x.get("conflict")
                and any(p in en_keys_set for p in x["conflict"].get("partners", []))
            ]
            internal_conflict = len(conflicting_in_slot) > 0

            icon_file = self.slot_icons_dir / f"{sid}.png"
            official_icon_url = (
                f"/slot-icons/{sid}.png?v={int(icon_file.stat().st_mtime)}"
                if icon_file.is_file()
                else ""
            )

            slots_out.append(
                {
                    "id": sid,
                    "group": sdef["group"],
                    "name": sdef["name"],
                    "cn": sdef.get("cn") or sdef["name"],
                    "tag": sdef.get("tag") or "",
                    "exclusive": bool(sdef.get("exclusive", False)),
                    "color": sdef.get("color") or "#475569",
                    "fit": sdef.get("fit") or "cover-top",
                    "sys_icon": sdef.get("sys_icon") or "",
                    "is_custom": bool(sdef.get("is_custom", False)),
                    "total": len(bucket),
                    "enabled": len(en_list),
                    "conflict_count": len(conflicting_in_slot),
                    "has_conflict": internal_conflict,
                    "official_icon_url": official_icon_url,
                    "cover_url": cover_mod["thumb_url"] if cover_mod else "",
                    "active_thumb_url": en_list[0]["thumb_url"] if en_list else "",
                    "active_title": en_list[0]["display_title"] if en_list else "",
                    "mod_keys": [x["mod_key"] for x in bucket],
                    "enabled_keys": [x["mod_key"] for x in en_list],
                }
            )

        missing_official_icons = sum(
            1
            for sdef in self.slots.official_slots
            if (sdef.get("wiki_page") or sdef.get("wiki_file"))
            and not (self.slot_icons_dir / f"{sdef['id']}.png").is_file()
        )

        numeric_ws_count = sum(
            1
            for m in mods
            if m["workshop_id"] and m["display_title"].strip().isdigit() and m["ws_status"] != "removed"
        )
        unsynced_ws_count = sum(
            1 for m in mods if m["workshop_id"] and m["ws_fetched_at"] <= 0
        )
        removed_ws_count = sum(
            1 for m in mods if m["workshop_id"] and m["ws_status"] in ("removed", "banned")
        )

        # Category counts
        cat_counts: dict[str, dict[str, int]] = defaultdict(lambda: {"total": 0, "enabled": 0})
        all_tags: dict[str, int] = defaultdict(int)
        for m in mods:
            c = cat_counts[m["category"]]
            c["total"] += 1
            if m["enabled"]:
                c["enabled"] += 1
            for t in m["tags"]:
                all_tags[t] += 1

        categories_out = []
        for cat in self.classifier.get_category_schema():
            cid = cat["id"]
            categories_out.append(
                {
                    **cat,
                    "total": cat_counts[cid]["total"],
                    "enabled": cat_counts[cid]["enabled"],
                }
            )

        stats = {
            "total": len(mods),
            "enabled": len(enabled_mods),
            "disabled": len(disabled_mods),
            "vaulted": sum(1 for m in mods if m["storage_location"] == "vault"),
            "workshop": sum(1 for m in mods if m["source"] == "workshop"),
            "local": sum(1 for m in mods if m["source"] == "local"),
            "total_bytes": sum(m["file_size"] for m in mods),
            "conflict_files": conflicts["conflicting_file_count"],
            "conflict_mods": conflicts["conflicting_mod_count"],
            "conflict_pairs": conflicts["pair_count"],
            "conflict_groups": conflicts["group_count"],
            "numeric_ws_count": numeric_ws_count,
            "unsynced_ws_count": unsynced_ws_count,
            "removed_ws_count": removed_ws_count,
            "missing_official_icons": missing_official_icons,
        }

        return {
            "mods": mods,
            "enabled_order": enabled_order,
            "conflicts": conflicts,
            "slots": slots_out,
            "slot_groups": self.slots.groups,
            "profiles": self.db.list_profiles(include_system=False),
            "categories": categories_out,
            "tags": [{"name": k, "count": v} for k, v in sorted(all_tags.items(), key=lambda kv: (-kv[1], kv[0]))],
            "addonlist_locked": addonlist_locked,
            "versus_active": has_versus_snapshot(self.db),
            "game_running": is_l4d2_running(),
            "backups_count": backups_count,
            "settings": settings,
            "stats": stats,
            "configured": bool(l4d2_dir and l4d2_dir.is_dir()),
        }

    # ------------------------------------------------------------------
    # Enable / Disable / Load Order / Conflict Resolution
    # ------------------------------------------------------------------
    def _apply_enabled_order(self, desired_enabled_order: list[str]) -> dict[str, Any]:
        """Synchronize desired enabled order to both physical Vault (if enabled) and addonlist.txt."""
        settings = self.db.get_settings()
        alm = self._addonlist()
        mods = self.db.list_mods_joined()
        mods_by_key = {m["mod_key"]: m for m in mods}

        desired_clean: list[str] = []
        seen: set[str] = set()
        for k in desired_enabled_order:
            ck = canonical_mod_key(k)
            if ck in mods_by_key and ck not in seen:
                seen.add(ck)
                desired_clean.append(ck)
        desired_set = set(desired_clean)

        use_vault = settings.get("disable_mode") == "vault"
        use_hardlink = bool(settings.get("vault_use_hardlink", False))

        if use_vault:
            vm = self._vault()
            # Enable -> restore from vault if vaulted
            for mk in desired_clean:
                m = mods_by_key[mk]
                if m["storage_location"] == "vault":
                    new_path = vm.restore_from_vault(mk, use_hardlink=use_hardlink)
                    self.db.update_mod_location(mk, "active", str(new_path))
            # Disable -> move to vault if active
            for mk, m in mods_by_key.items():
                if mk not in desired_set and m["storage_location"] == "active":
                    new_path = vm.move_to_vault(mk, use_hardlink=use_hardlink)
                    self.db.update_mod_location(mk, "vault", str(new_path))
        else:
            # In soft addonlist mode, if any desired enabled mod is currently vaulted, restore it first
            vm = self._vault()
            for mk in desired_clean:
                m = mods_by_key[mk]
                if m["storage_location"] == "vault":
                    new_path = vm.restore_from_vault(mk, use_hardlink=False)
                    self.db.update_mod_location(mk, "active", str(new_path))

        # Preserve disabled mods order after enabled mods in addonlist.txt (only active files need entries,
        # but keeping disabled active mods as "0" is essential so L4D2 does not auto-enable them!)
        _, old_order = alm.read_state_map()
        old_rank = {k: i for i, k in enumerate(old_order)}

        disabled_active = [
            mk for mk, m in mods_by_key.items()
            if mk not in desired_set and (not use_vault) and m["storage_location"] == "active"
        ]
        disabled_active.sort(key=lambda k: (old_rank.get(k, 999999), k))

        # Preserve any unknown/orphan keys at the bottom unless explicitly cleaned
        known_keys = set(mods_by_key.keys())
        existing_entries = alm.read_entries()
        preserved_unknown = [
            (e.raw_key, e.enabled) for e in existing_entries if e.mod_key not in known_keys
        ]

        ordered_pairs: list[tuple[str, bool]] = []
        for mk in desired_clean:
            ordered_pairs.append((mods_by_key[mk]["addonlist_key"], True))
        for mk in disabled_active:
            ordered_pairs.append((mods_by_key[mk]["addonlist_key"], False))
        ordered_pairs.extend(preserved_unknown)

        alm.write_entries(
            ordered_pairs,
            lock_readonly=bool(settings.get("lock_addonlist_readonly", False)),
            backup=True,
        )
        return self.get_full_state()

    def set_mods_enabled(
        self,
        mod_keys: list[str],
        enabled: bool,
        include_bundle: bool = True,
    ) -> dict[str, Any]:
        state = self.get_full_state()
        mods_by_key = {m["mod_key"]: m for m in state["mods"]}
        auto_bundle = bool(state["settings"].get("auto_bundle_maps", True)) and include_bundle

        targets: set[str] = set()
        for raw_k in mod_keys:
            ck = canonical_mod_key(raw_k)
            if ck not in mods_by_key:
                continue
            targets.add(ck)
            if auto_bundle and mods_by_key[ck]["bundle_members"]:
                targets.update(mods_by_key[ck]["bundle_members"])

        current_enabled: list[str] = list(state["enabled_order"])
        if enabled:
            current_set = set(current_enabled)
            for k in sorted(targets):
                if k not in current_set:
                    current_enabled.append(k)
        else:
            current_enabled = [k for k in current_enabled if k not in targets]

        return self._apply_enabled_order(current_enabled)

    def set_load_order(self, ordered_enabled_keys: list[str]) -> dict[str, Any]:
        return self._apply_enabled_order(ordered_enabled_keys)

    def resolve_conflict(self, action: str, winner_key: str, loser_key: str) -> dict[str, Any]:
        w = canonical_mod_key(winner_key)
        l = canonical_mod_key(loser_key)
        state = self.get_full_state()
        order = list(state["enabled_order"])

        if action == "disable_loser":
            return self.set_mods_enabled([l], False, include_bundle=False)
        if action == "disable_winner":
            return self.set_mods_enabled([w], False, include_bundle=False)
        if action == "swap":
            if w in order and l in order:
                order.remove(l)
                idx = order.index(w)
                order.insert(idx, l)
                return self._apply_enabled_order(order)
        raise ValueError(f"未知的冲突处理动作: {action}")

    def equip_in_slot(self, slot_id: str, mod_key: str, exclusive: bool = True) -> dict[str, Any]:
        """Wardrobe-style 1-click equip inside a slot.

        When *exclusive* is True, enables *mod_key* (and its bundle siblings) while
        automatically disabling all other mods in the same *slot_id* to prevent conflicts.
        """
        ck = canonical_mod_key(mod_key)
        state = self.get_full_state()
        slot_obj = next((s for s in state["slots"] if s["id"] == slot_id), None)
        if not slot_obj:
            raise ValueError(f"未找到槽位: {slot_id}")

        mods_by_key = {m["mod_key"]: m for m in state["mods"]}
        if ck not in mods_by_key:
            raise ValueError(f"未找到 Mod: {mod_key}")

        auto_bundle = bool(state["settings"].get("auto_bundle_maps", True))
        keep_set: set[str] = {ck}
        if auto_bundle and mods_by_key[ck]["bundle_members"]:
            keep_set.update(mods_by_key[ck]["bundle_members"])

        next_order = list(state["enabled_order"])
        if exclusive:
            disable_set = {k for k in slot_obj["mod_keys"] if k not in keep_set}
            next_order = [k for k in next_order if k not in disable_set]

        existing_set = set(next_order)
        for k in sorted(keep_set):
            if k not in existing_set:
                next_order.insert(0, k)
                existing_set.add(k)

        return self._apply_enabled_order(next_order)

    def resolve_conflict_group(
        self, action: str, group_members: list[str], target_key: str
    ) -> dict[str, Any]:
        """Resolve an entire multi-mod conflict cluster in one click."""
        target = canonical_mod_key(target_key)
        members = [canonical_mod_key(k) for k in group_members]
        state = self.get_full_state()
        order = list(state["enabled_order"])

        if action == "keep_only":
            others = {k for k in members if k != target}
            next_order = [k for k in order if k not in others]
            if target not in next_order:
                next_order.insert(0, target)
            return self._apply_enabled_order(next_order)

        if action == "promote_top":
            present_indices = [order.index(k) for k in members if k in order]
            if target in order and present_indices:
                top_idx = min(present_indices)
                order.remove(target)
                order.insert(top_idx, target)
                return self._apply_enabled_order(order)
            return state

        raise ValueError(f"未知的冲突组操作: {action}")

    def create_custom_slot(
        self, name: str, cn: str = "", exclusive: bool = False, color: str = "#6366f1"
    ) -> dict[str, Any]:
        import uuid

        if not name.strip():
            raise ValueError("槽位名称不能为空。")
        sid = f"custom_{uuid.uuid4().hex[:8]}"
        slot = self.db.create_custom_slot(sid, name, cn or name, exclusive, color)
        return {"slot": slot, "state": self.get_full_state()}

    def delete_custom_slot(self, slot_id: str) -> dict[str, Any]:
        self.db.delete_custom_slot(slot_id)
        icon_file = self.slot_icons_dir / f"{slot_id}.png"
        if icon_file.is_file():
            try:
                icon_file.unlink()
            except OSError:
                pass
        return self.get_full_state()

    def sync_slot_icons(self, force: bool = False) -> dict[str, Any]:
        res = sync_official_slot_icons(self.slots.official_slots, self.slot_icons_dir, force=force)
        return {**res, "state": self.get_full_state()}

    def set_slot_icon(self, slot_id: str, image_path: str | Path) -> dict[str, Any]:
        save_custom_slot_icon(slot_id, image_path, self.slot_icons_dir)
        return self.get_full_state()

    def restore_all_from_vault(self) -> dict[str, Any]:
        """Move all vaulted mods back to addons/ (marked disabled in addonlist.txt)."""
        vm = self._vault()
        mods = self.db.list_mods_joined()
        restored = 0
        for m in mods:
            if m["storage_location"] == "vault":
                new_path = vm.restore_from_vault(m["mod_key"], use_hardlink=False)
                self.db.update_mod_location(m["mod_key"], "active", str(new_path))
                restored += 1
        # Keep currently enabled list intact so restored mods stay disabled in addonlist.txt
        state = self.get_full_state()
        self.db.set_settings({"disable_mode": "addonlist"})
        new_state = self._apply_enabled_order(state["enabled_order"])
        return {"restored": restored, "state": new_state}

    # ------------------------------------------------------------------
    # User Metadata (Zero-Invasion)
    # ------------------------------------------------------------------
    def update_mod_meta(self, mod_key: str, patch: dict[str, Any]) -> dict[str, Any]:
        self.db.upsert_user_meta(canonical_mod_key(mod_key), patch)
        return self.get_full_state()

    def batch_update_meta(self, mod_keys: list[str], patch: dict[str, Any]) -> dict[str, Any]:
        existing_map = {m["mod_key"]: m for m in self.db.list_mods_joined()}
        for raw_k in mod_keys:
            ck = canonical_mod_key(raw_k)
            if ck not in existing_map:
                continue
            item_patch = dict(patch)
            if "add_tag" in item_patch:
                tag = str(item_patch.pop("add_tag") or "").strip()
                if tag:
                    cur = list(existing_map[ck]["tags"])
                    if tag not in cur:
                        cur.append(tag)
                    item_patch["tags"] = cur
            if "remove_tag" in item_patch:
                tag = str(item_patch.pop("remove_tag") or "").strip()
                cur = [t for t in existing_map[ck]["tags"] if t != tag]
                item_patch["tags"] = cur
            self.db.upsert_user_meta(ck, item_patch)
        return self.get_full_state()

    # ------------------------------------------------------------------
    # VPK File Tree Inspector & Extraction
    # ------------------------------------------------------------------
    def inspect_mod(self, mod_key: str) -> dict[str, Any]:
        ck = canonical_mod_key(mod_key)
        mods = {m["mod_key"]: m for m in self.db.list_mods_joined()}
        m = mods.get(ck)
        if not m:
            raise FileNotFoundError(f"未找到 Mod: {mod_key}")
        vpk_path = Path(m["abs_path"])
        arc = VPKArchive(vpk_path)

        addoninfo_raw = ""
        info_entry = arc.get_entry("addoninfo.txt")
        if info_entry is not None:
            try:
                addoninfo_raw = decode_text_bytes(arc.read_entry_bytes(info_entry))
            except Exception:
                addoninfo_raw = ""

        missions_raw: list[dict[str, str]] = []
        for e in arc:
            if e.norm_path.startswith("missions/") and e.norm_path.endswith(".txt"):
                try:
                    missions_raw.append(
                        {"path": e.path, "text": decode_text_bytes(arc.read_entry_bytes(e))}
                    )
                except Exception:
                    pass

        return {
            "mod_key": ck,
            "vpk_version": arc.version,
            "entry_count": len(arc),
            "tree": arc.build_tree_structure(),
            "addoninfo_raw": addoninfo_raw,
            "missions_raw": missions_raw,
        }

    def extract_vpk_entry(self, mod_key: str, entry_path: str, dest_path: str | Path) -> dict[str, Any]:
        ck = canonical_mod_key(mod_key)
        mods = {m["mod_key"]: m for m in self.db.list_mods_joined()}
        m = mods.get(ck)
        if not m:
            raise FileNotFoundError(f"未找到 Mod: {mod_key}")
        arc = VPKArchive(m["abs_path"])
        out = arc.extract_entry(entry_path, dest_path)
        return {"extracted_to": str(out), "size": out.stat().st_size}

    # ------------------------------------------------------------------
    # Steam Workshop Sync & Collections
    # ------------------------------------------------------------------
    def sync_workshop(
        self,
        mod_keys: list[str] | None = None,
        download_thumbs: bool = True,
        only_unsynced: bool = False,
    ) -> dict[str, Any]:
        mods = self.db.list_mods_joined()
        target_set = {canonical_mod_key(k) for k in mod_keys} if mod_keys else None

        ws_mods = [
            m for m in mods
            if m["workshop_id"]
            and (target_set is None or m["mod_key"] in target_set)
            and (not only_unsynced or m["ws_fetched_at"] <= 0)
        ]
        ws_ids = sorted({m["workshop_id"] for m in ws_mods})
        if not ws_ids:
            return {"synced": 0, "removed": 0, "thumbs": 0, "state": self.get_full_state()}

        details = fetch_published_file_details(ws_ids, include_removed=True)
        thumbs_downloaded = 0
        if download_thumbs:
            has_vpk_thumb = {m["workshop_id"]: bool(m["thumb_file"]) for m in ws_mods}
            for item in details:
                wid = item["workshop_id"]
                if item.get("ws_preview_url") and not has_vpk_thumb.get(wid):
                    tf = download_preview_thumbnail(item["ws_preview_url"], wid, self.thumbs_dir)
                    if tf:
                        item["ws_thumb_file"] = tf
                        thumbs_downloaded += 1

        self.db.upsert_workshop_items(details)
        self.scanner._reconcile_multipart_bundles()
        ok_count = sum(1 for d in details if d.get("ws_status") == "ok")
        removed_count = sum(1 for d in details if d.get("ws_status") != "ok")
        return {
            "synced": ok_count,
            "removed": removed_count,
            "thumbs": thumbs_downloaded,
            "state": self.get_full_state(),
        }

    def lookup_workshop_item(self, url_or_id: str) -> dict[str, Any]:
        item = lookup_workshop_item(url_or_id)
        mods = self.db.list_mods_joined()
        local = next((m for m in mods if m["workshop_id"] == item["workshop_id"]), None)
        item["installed"] = local is not None
        item["mod_key"] = local["mod_key"] if local else ""
        return item

    def fetch_workshop_collection(
        self, url_or_id: str, mode: str = "incremental"
    ) -> dict[str, Any]:
        """Load a Steam Workshop Collection with 3 modes:
        - 'cache': instant 0-network load from local SQLite cache (falls back to 'incremental' on miss)
        - 'incremental' (default): 1 lightweight manifest call + fetch ONLY new/uncached child IDs,
          returning exact diff (added_count / dropped_count / is_new flags)
        - 'full': force re-fetch all items concurrently to refresh stats/descriptions/removed status
        """
        t0 = time.perf_counter()
        col_id = extract_workshop_id(url_or_id)
        if not col_id:
            raise ValueError("无法识别合集 ID，请粘贴有效的 Steam 创意工坊合集链接或数字 ID。")

        prev_cache = self.db.get_collection_cache(col_id)
        prev_child_ids = {str(c["id"]) for c in (prev_cache["children"] if prev_cache else [])}

        # Mode 1: Instant cache reopen (zero network calls)
        if mode == "cache" and prev_cache:
            children = prev_cache["children"]
            child_ids = [str(c["id"]) for c in children]
            cached_map = self.db.get_workshop_cache_map(child_ids)
            if len(cached_map) >= max(1, int(len(child_ids) * 0.9)):
                col = assemble_collection_payload(col_id, prev_cache, children, cached_map)
                col["sync_info"] = {
                    "mode": "cache",
                    "elapsed_ms": int((time.perf_counter() - t0) * 1000),
                    "fetched_from_net": 0,
                    "hit_from_cache": len(cached_map),
                    "added_count": 0,
                    "dropped_count": 0,
                    "cached_at": prev_cache["fetched_at"],
                }
                return self._finalize_collection_result(col)

        # Mode 2 & 3: Fetch live manifest (1 fast API call, ~0.3s even for 558 items)
        col_id, children = fetch_collection_manifest(col_id)
        child_ids = [c["id"] for c in children]
        child_type_map = {c["id"]: int(c.get("filetype") or 0) for c in children}
        new_child_set = set(child_ids)

        added_ids = (new_child_set - prev_child_ids) if prev_cache else set()
        dropped_count = len(prev_child_ids - new_child_set) if prev_cache else 0

        if mode == "full":
            cached_map: dict[str, dict[str, Any]] = {}
            missing_ids = [col_id] + child_ids
        else:
            cached_map = self.db.get_workshop_cache_map([col_id] + child_ids)
            missing_ids = []
            # Refresh header if never cached
            if col_id not in cached_map or not cached_map[col_id].get("ws_title"):
                missing_ids.append(col_id)
            for cid in child_ids:
                c_meta = cached_map.get(cid)
                if c_meta is None:
                    missing_ids.append(cid)
                elif (
                    c_meta.get("ws_status") == "ok"
                    and child_type_map.get(cid, 0) != 2
                    and not c_meta.get("ws_file_url")
                ):
                    # Backfill missing ws_file_url for records cached before upgrade
                    missing_ids.append(cid)

        fetched_count = 0
        if missing_ids:
            fetched_items = fetch_published_file_details(missing_ids, include_removed=True)
            fetched_count = len(fetched_items)
            if fetched_items:
                self.db.upsert_workshop_items(fetched_items)
                for it in fetched_items:
                    cached_map[it["workshop_id"]] = it

        col_meta = cached_map.get(col_id) or (prev_cache or {})
        col = assemble_collection_payload(
            col_id, col_meta, children, cached_map, added_ids=added_ids
        )

        # Persist updated collection manifest snapshot for future instant open & incremental diff
        self.db.save_collection_cache(
            collection_id=col_id,
            title=col["title"],
            description=col["description"],
            preview_url=col["preview_url"],
            children=children,
        )

        col["sync_info"] = {
            "mode": "full" if mode == "full" else "incremental",
            "elapsed_ms": int((time.perf_counter() - t0) * 1000),
            "fetched_from_net": fetched_count,
            "hit_from_cache": max(0, len(child_ids) - max(0, fetched_count - (1 if col_id in missing_ids else 0))),
            "added_count": len(added_ids),
            "dropped_count": dropped_count,
            "cached_at": time.time(),
        }
        return self._finalize_collection_result(col)

    def _finalize_collection_result(self, col: dict[str, Any]) -> dict[str, Any]:
        state = self.get_full_state()
        by_ws = {m["workshop_id"]: m for m in state["mods"] if m["workshop_id"]}
        installed_count = 0
        for item in col["items"]:
            local = by_ws.get(item["workshop_id"])
            if local:
                installed_count += 1
                item["installed"] = True
                item["enabled"] = local["enabled"]
                item["mod_key"] = local["mod_key"]
                item["local_source"] = local["source"]
            else:
                item["installed"] = False
                item["enabled"] = False
                item["mod_key"] = ""
                item["local_source"] = ""
        col["installed_count"] = installed_count
        col["missing_count"] = col["item_count"] - installed_count

        # Save to recent collections history (max 12)
        recents = list(self.db.get_setting("recent_collections", []) or [])
        recents = [r for r in recents if str(r.get("collection_id")) != str(col["collection_id"])]
        recents.insert(
            0,
            {
                "collection_id": col["collection_id"],
                "title": col["title"],
                "item_count": col["item_count"],
                "preview_url": col.get("preview_url") or "",
                "visited_at": int(time.time()),
            },
        )
        self.db.set_settings({"recent_collections": recents[:12]})
        col["recent_collections"] = recents[:12]
        return col

    def remove_recent_collection(self, collection_id: str) -> list[dict[str, Any]]:
        recents = list(self.db.get_setting("recent_collections", []) or [])
        recents = [r for r in recents if str(r.get("collection_id")) != str(collection_id)]
        self.db.set_settings({"recent_collections": recents})
        self.db.delete_collection_cache(collection_id)
        return recents

    def get_download_status(self) -> dict[str, Any]:
        with self._dl_lock:
            snap = {
                **self._dl_state,
                "items": [dict(x) for x in self._dl_state["items"]],
            }
            needs_refresh = bool(self._dl_state.get("needs_refresh"))
            if needs_refresh and not self._dl_state["running"]:
                self._dl_state["needs_refresh"] = False
        if needs_refresh and not snap["running"]:
            snap["state"] = self.get_full_state()
        return snap

    def cancel_workshop_download(self) -> dict[str, Any]:
        self._dl_cancel.set()
        with self._dl_lock:
            self._dl_state["cancelled"] = True
        return self.get_download_status()

    def start_workshop_download(
        self,
        items: list[dict[str, Any]],
        auto_enable: bool = False,
    ) -> dict[str, Any]:
        """Start background concurrent download of selected Workshop VPK items into addons/ws_<id>.vpk."""
        l4d2_dir, _ = self._ensure_paths()
        if not l4d2_dir or not l4d2_dir.is_dir():
            raise ValueError("请先在设置中配置 Left 4 Dead 2 游戏目录。")
        if not items:
            raise ValueError("请先勾选至少 1 个要下载的 Mod。")

        with self._dl_lock:
            if self._dl_state["running"]:
                raise RuntimeError("当前已有下载任务在进行中，请等待完成或先取消。")

        # Deduplicate & fill missing metadata via Steam API if caller passed only workshop_ids
        clean_items: list[dict[str, Any]] = []
        seen_ids: set[str] = set()
        need_meta_ids: list[str] = []
        for raw in items:
            wid = str(raw.get("workshop_id") or "").strip()
            if not wid.isdigit() or wid in seen_ids:
                continue
            seen_ids.add(wid)
            entry = dict(raw)
            entry["workshop_id"] = wid
            if not entry.get("file_url") and not entry.get("ws_file_url"):
                need_meta_ids.append(wid)
            clean_items.append(entry)

        if need_meta_ids:
            fetched = fetch_published_file_details(need_meta_ids, include_removed=False)
            by_id = {d["workshop_id"]: d for d in fetched}
            for entry in clean_items:
                m = by_id.get(entry["workshop_id"])
                if m:
                    entry.setdefault("title", m["ws_title"])
                    entry["file_url"] = m.get("ws_file_url") or ""
                    entry["preview_url"] = m.get("ws_preview_url") or entry.get("preview_url") or ""
                    entry["file_size"] = m.get("ws_file_size") or entry.get("file_size") or 0
                    entry["description"] = m.get("ws_description") or entry.get("description") or ""
                    entry["tags"] = m.get("ws_tags") or entry.get("tags") or []
                    entry["subscriptions"] = m.get("ws_subscriptions") or entry.get("subscriptions") or 0
                    entry["favorited"] = m.get("ws_favorited") or entry.get("favorited") or 0
                    entry["updated_at"] = m.get("ws_updated_at") or entry.get("updated_at") or 0

        if not clean_items:
            raise ValueError("没有有效的工坊 Mod 可供下载。")

        self._dl_cancel.clear()
        total_bytes = sum(int(x.get("file_size") or 0) for x in clean_items)
        queue_items = [
            {
                "workshop_id": x["workshop_id"],
                "title": x.get("title") or x.get("ws_title") or f"Workshop #{x['workshop_id']}",
                "status": "queued",
                "bytes": 0,
                "total_bytes": int(x.get("file_size") or 0),
                "error": "",
                "filename": "",
            }
            for x in clean_items
        ]
        with self._dl_lock:
            self._dl_state = {
                "running": True,
                "cancelled": False,
                "total": len(clean_items),
                "completed": 0,
                "failed": 0,
                "total_bytes": total_bytes,
                "downloaded_bytes": 0,
                "started_at": time.time(),
                "finished_at": 0.0,
                "auto_enable": bool(auto_enable),
                "items": queue_items,
                "needs_refresh": False,
            }

        addons_dir = l4d2_dir / "addons"

        def _worker() -> None:
            downloaded_keys: list[str] = []
            cache_records: list[dict[str, Any]] = []

            def _run_one(idx: int, meta: dict[str, Any]) -> None:
                if self._dl_cancel.is_set():
                    with self._dl_lock:
                        self._dl_state["items"][idx]["status"] = "cancelled"
                    return

                with self._dl_lock:
                    self._dl_state["items"][idx]["status"] = "downloading"

                def _on_prog(done_b: int, tot_b: int) -> None:
                    with self._dl_lock:
                        it = self._dl_state["items"][idx]
                        it["bytes"] = done_b
                        if tot_b > 0:
                            it["total_bytes"] = tot_b
                        self._dl_state["downloaded_bytes"] = sum(
                            x["bytes"] for x in self._dl_state["items"]
                        )
                        self._dl_state["total_bytes"] = sum(
                            max(x["total_bytes"], x["bytes"]) for x in self._dl_state["items"]
                        )

                try:
                    try:
                        res = download_workshop_vpk(
                            meta,
                            addons_dir=addons_dir,
                            thumbs_dir=self.thumbs_dir,
                            cancel_event=self._dl_cancel,
                            progress_cb=_on_prog,
                        )
                    except Exception as first_err:
                        if isinstance(first_err, InterruptedError):
                            raise
                        # Refresh file_url once from Steam API in case cached URL changed
                        refreshed = fetch_published_file_details([meta["workshop_id"]], include_removed=False)
                        if refreshed and refreshed[0].get("ws_file_url") and refreshed[0]["ws_file_url"] != meta.get("file_url"):
                            meta["file_url"] = refreshed[0]["ws_file_url"]
                            res = download_workshop_vpk(
                                meta,
                                addons_dir=addons_dir,
                                thumbs_dir=self.thumbs_dir,
                                cancel_event=self._dl_cancel,
                                progress_cb=_on_prog,
                            )
                        else:
                            raise
                    with self._dl_lock:
                        it = self._dl_state["items"][idx]
                        it["status"] = "done"
                        it["bytes"] = res["bytes"]
                        it["total_bytes"] = res["bytes"]
                        it["filename"] = res["filename"]
                        self._dl_state["completed"] += 1
                        self._dl_state["downloaded_bytes"] = sum(
                            x["bytes"] for x in self._dl_state["items"]
                        )
                    downloaded_keys.append(res["filename"].lower())
                    cache_records.append(
                        {
                            "workshop_id": meta["workshop_id"],
                            "ws_title": meta.get("title") or meta.get("ws_title") or "",
                            "ws_preview_url": meta.get("preview_url") or meta.get("ws_preview_url") or "",
                            "ws_thumb_file": res.get("thumb_file") or "",
                            "ws_description": meta.get("description") or meta.get("ws_description") or "",
                            "ws_tags": meta.get("tags") or meta.get("ws_tags") or [],
                            "ws_updated_at": int(meta.get("updated_at") or meta.get("ws_updated_at") or 0),
                            "ws_file_size": res["bytes"],
                            "ws_status": "ok",
                            "ws_subscriptions": int(meta.get("subscriptions") or meta.get("ws_subscriptions") or 0),
                            "ws_favorited": int(meta.get("favorited") or meta.get("ws_favorited") or 0),
                        }
                    )
                except InterruptedError:
                    with self._dl_lock:
                        self._dl_state["items"][idx]["status"] = "cancelled"
                except Exception as exc:
                    with self._dl_lock:
                        it = self._dl_state["items"][idx]
                        it["status"] = "error"
                        it["error"] = str(exc)
                        self._dl_state["failed"] += 1

            try:
                with ThreadPoolExecutor(max_workers=2) as pool:
                    futs = [pool.submit(_run_one, i, m) for i, m in enumerate(clean_items)]
                    for fut in as_completed(futs):
                        fut.result()

                if cache_records:
                    self.db.upsert_workshop_items(cache_records)
                if downloaded_keys:
                    # Scan newly downloaded VPKs and explicitly sync addonlist.txt
                    # so auto_enable=False writes them as "0" (preventing L4D2 from auto-enabling!)
                    st_before = self.get_full_state()
                    enabled_before = list(st_before["enabled_order"])
                    self.scan_mods(force=False)
                    if auto_enable:
                        self.set_mods_enabled(downloaded_keys, True, include_bundle=False)
                    else:
                        self._apply_enabled_order(enabled_before)
            finally:
                with self._dl_lock:
                    self._dl_state["running"] = False
                    self._dl_state["finished_at"] = time.time()
                    self._dl_state["needs_refresh"] = True

        threading.Thread(target=_worker, daemon=True, name="l4d2-ws-downloader").start()
        return self.get_download_status()

    def open_steam_batch(self, workshop_ids: list[str]) -> dict[str, Any]:
        """Open selected Workshop item pages inside the local Steam Client with gentle staggering."""
        clean = [str(w).strip() for w in workshop_ids if str(w).strip().isdigit()]
        if not clean:
            return {"opened": 0}
        capped = clean[:10]

        def _opener() -> None:
            for idx, wid in enumerate(capped):
                try:
                    open_external_url(f"steam://url/CommunityFilePage/{wid}")
                except Exception:
                    pass
                if idx + 1 < len(capped):
                    time.sleep(0.3)

        threading.Thread(target=_opener, daemon=True).start()
        return {"opened": len(capped), "capped": len(clean) > len(capped)}

    def create_profile_from_collection(self, name: str, workshop_ids: list[str]) -> dict[str, Any]:
        mods = self.db.list_mods_joined()
        by_ws = {m["workshop_id"]: m["mod_key"] for m in mods if m["workshop_id"]}
        matched_keys = [by_ws[wid] for wid in workshop_ids if wid in by_ws]
        if not matched_keys:
            raise ValueError("该合集中没有任何已安装到本地的 Mod。")
        prof = self.db.save_profile(
            profile_id=create_profile_id(),
            name=name.strip() or "工坊合集预设",
            enabled_keys=matched_keys,
            scope="all",
            description=f"从 Steam 创意工坊合集导入 ({len(matched_keys)} 个本地已装 Mod)",
        )
        return {"profile": prof, "state": self.get_full_state()}

    # ------------------------------------------------------------------
    # Profiles, Versus Pure Mode, Friend Share & Diff
    # ------------------------------------------------------------------
    def save_profile(
        self,
        name: str,
        scope: str = "all",
        description: str = "",
        profile_id: str = "",
        enabled_keys: list[str] | None = None,
    ) -> dict[str, Any]:
        if not name.strip():
            raise ValueError("预设名称不能为空。")
        state = self.get_full_state()
        mods_by_key = {m["mod_key"]: m for m in state["mods"]}

        if enabled_keys is None:
            keys = list(state["enabled_order"])
            if scope not in ("all", "all_keep_maps"):
                keys = [k for k in keys if k in mods_by_key and mods_by_key[k]["category"] == scope]
        else:
            keys = [canonical_mod_key(k) for k in enabled_keys]

        pid = profile_id.strip() or create_profile_id()
        prof = self.db.save_profile(
            profile_id=pid,
            name=name.strip(),
            enabled_keys=keys,
            scope=scope,
            description=description,
        )
        return {"profile": prof, "state": self.get_full_state()}

    def apply_profile(self, profile_id: str, scope_override: str | None = None) -> dict[str, Any]:
        prof = self.db.get_profile(profile_id)
        if not prof:
            raise ValueError("未找到指定预设方案。")
        state = self.get_full_state()
        mods_by_key = {m["mod_key"]: m for m in state["mods"]}
        scope = scope_override or prof["scope"] or "all"
        next_order = compute_scoped_apply(
            profile_enabled_keys=prof["enabled_keys"],
            scope=scope,
            current_enabled_order=state["enabled_order"],
            all_mods_by_key=mods_by_key,
        )
        return self._apply_enabled_order(next_order)

    def delete_profile(self, profile_id: str) -> dict[str, Any]:
        self.db.delete_profile(profile_id)
        return self.get_full_state()

    def export_profile(self, profile_id: str) -> dict[str, Any]:
        prof = self.db.get_profile(profile_id)
        if not prof:
            raise ValueError("未找到指定预设。")
        mods_by_key = {m["mod_key"]: m for m in self.db.list_mods_joined()}
        return {
            "filename": f"{prof['name']}.l4d2profile.json",
            "content": export_profile_json(prof, mods_by_key),
        }

    def import_profile(self, raw_json: str) -> dict[str, Any]:
        parsed = parse_imported_profile_json(raw_json)
        prof = self.db.save_profile(
            profile_id=create_profile_id(),
            name=parsed["name"],
            enabled_keys=parsed["enabled_keys"],
            scope=parsed["scope"],
            description=parsed["description"],
        )
        return {"profile": prof, "state": self.get_full_state()}

    def toggle_versus_mode(self, enable: bool) -> dict[str, Any]:
        state = self.get_full_state()
        if enable:
            if not has_versus_snapshot(self.db):
                self.db.save_profile(
                    profile_id=VERSUS_SNAPSHOT_ID,
                    name="对抗纯净模式前快照",
                    enabled_keys=state["enabled_order"],
                    scope="all",
                    is_system=True,
                )
            whitelist = [
                m["mod_key"]
                for m in state["mods"]
                if m["enabled"] and m["safe_for_versus"] and not m["has_vscript"] and not m["has_weapon_script"]
            ]
            return self._apply_enabled_order(whitelist)
        else:
            snap = self.db.get_profile(VERSUS_SNAPSHOT_ID)
            if not snap:
                return state
            next_state = self._apply_enabled_order(snap["enabled_keys"])
            self.db.delete_profile(VERSUS_SNAPSHOT_ID)
            next_state["versus_active"] = False
            return next_state

    def export_friend_share(self) -> dict[str, str]:
        state = self.get_full_state()
        mods_by_key = {m["mod_key"]: m for m in state["mods"]}
        return export_friend_share_bundle(state["enabled_order"], mods_by_key)

    def diff_friend_share(self, raw_input: str) -> dict[str, Any]:
        friend_items = parse_friend_share_input(raw_input)
        if not friend_items:
            raise ValueError("未能从输入中解析出任何 Mod，请粘贴分享码、JSON 或创意工坊链接。")
        state = self.get_full_state()
        mods_by_key = {m["mod_key"]: m for m in state["mods"]}
        return diff_friend_list(friend_items, mods_by_key, set(state["enabled_order"]))

    def apply_friend_alignment(self, mode: str, matched_keys: list[str]) -> dict[str, Any]:
        clean = [canonical_mod_key(k) for k in matched_keys]
        if mode == "exact":
            return self._apply_enabled_order(clean)
        if mode == "enable_missing":
            return self.set_mods_enabled(clean, True, include_bundle=False)
        raise ValueError(f"未知的对齐模式: {mode}")

    # ------------------------------------------------------------------
    # Diagnostics, Backups, Locks, Deletion, Import, Launch
    # ------------------------------------------------------------------
    def get_diagnostics(self) -> dict[str, Any]:
        state = self.get_full_state()
        alm = self._addonlist()
        raw_entries = [
            {"mod_key": e.mod_key, "raw_key": e.raw_key, "enabled": e.enabled}
            for e in alm.read_entries()
        ]
        return run_diagnostics(state["mods"], raw_entries, set(state["enabled_order"]))

    def clean_orphans(self) -> dict[str, Any]:
        alm = self._addonlist()
        settings = self.db.get_settings()
        mods_by_key = {m["mod_key"]: m for m in self.db.list_mods_joined()}
        entries = alm.read_entries()
        kept = [(e.raw_key, e.enabled) for e in entries if e.mod_key in mods_by_key]
        removed = len(entries) - len(kept)
        alm.write_entries(
            kept,
            lock_readonly=bool(settings.get("lock_addonlist_readonly", False)),
            backup=True,
        )
        return {"removed": removed, "state": self.get_full_state()}

    def clear_stale_thumbs(self) -> dict[str, int]:
        return {"removed": self.db.clear_stale_thumbs(self.thumbs_dir)}

    def delete_mods(self, mod_keys: list[str]) -> dict[str, Any]:
        vm = self._vault()
        deleted_files: list[str] = []
        for raw_k in mod_keys:
            ck = canonical_mod_key(raw_k)
            deleted_files.extend(vm.delete_mod_files(ck))
            self.db.delete_mod(ck)
        # Clean removed keys from addonlist.txt cleanly
        state = self.get_full_state()
        next_state = self._apply_enabled_order(state["enabled_order"])
        return {"deleted_files": deleted_files, "state": next_state}

    def list_backups(self) -> list[dict[str, Any]]:
        return self._addonlist().list_backups()

    def restore_backup(self, filename: str) -> dict[str, Any]:
        settings = self.db.get_settings()
        self._addonlist().restore_backup(
            filename, keep_readonly=bool(settings.get("lock_addonlist_readonly", False))
        )
        return self.get_full_state()

    def set_addonlist_lock(self, locked: bool) -> dict[str, Any]:
        self.db.set_settings({"lock_addonlist_readonly": bool(locked)})
        alm = self._addonlist()
        if alm.path.is_file():
            alm.set_locked(bool(locked))
        return self.get_full_state()

    def import_files(self, paths: list[str]) -> dict[str, Any]:
        l4d2_dir, _ = self._ensure_paths()
        if not l4d2_dir:
            raise ValueError("尚未配置 Left 4 Dead 2 游戏目录。")
        res = import_mod_files(paths, l4d2_dir)
        scan_res = self.scan_mods(force=False)
        return {
            "imported": res["imported"],
            "skipped": res["skipped"],
            "scan_stats": scan_res["scan_stats"],
            "state": scan_res["state"],
        }

    def launch_game(self, map_name: str = "") -> dict[str, Any]:
        l4d2_dir, _ = self._ensure_paths()
        if not l4d2_dir:
            raise ValueError("尚未配置 Left 4 Dead 2 游戏目录。")
        settings = self.db.get_settings()
        return launch_l4d2(
            l4d2_dir=l4d2_dir,
            launch_options=settings.get("launch_options") or [],
            custom_args=settings.get("custom_launch_args") or "",
            map_name=map_name,
            prefer_steam_uri=True,
        )

    def open_mod_location(self, mod_key: str) -> None:
        ck = canonical_mod_key(mod_key)
        mods = {m["mod_key"]: m for m in self.db.list_mods_joined()}
        m = mods.get(ck)
        if not m:
            raise FileNotFoundError("未找到 Mod 文件")
        open_in_explorer(m["abs_path"])

    def open_mod_external(self, mod_key: str) -> None:
        tool = str(self.db.get_setting("external_vpk_tool") or "").strip()
        ck = canonical_mod_key(mod_key)
        mods = {m["mod_key"]: m for m in self.db.list_mods_joined()}
        m = mods.get(ck)
        if not m:
            raise FileNotFoundError("未找到 Mod 文件")
        open_with_external_tool(tool, m["abs_path"])

    def open_url(self, url: str) -> None:
        open_external_url(url)
