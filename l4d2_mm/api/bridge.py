"""pywebview JsBridge exposing safe, consistent {ok, data, error} responses to the UI."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Callable

from l4d2_mm.service import ModManagerService


def _wrap(fn: Callable[..., Any], *args: Any, **kwargs: Any) -> dict[str, Any]:
    try:
        return {"ok": True, "data": fn(*args, **kwargs)}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


class ApiBridge:
    """Exposed as window.pywebview.api in desktop mode and via /api/<method> in web mode."""

    def __init__(self, service: ModManagerService) -> None:
        self._svc = service
        self._window: Any = None

    def bind_window(self, window: Any) -> None:
        self._window = window

    # --- Lifecycle & Settings ---
    def bootstrap(self) -> dict[str, Any]:
        return _wrap(self._svc.bootstrap)

    def update_settings(self, patch: dict[str, Any]) -> dict[str, Any]:
        return _wrap(self._svc.update_settings, patch)

    def scan_mods(self, force: bool = False) -> dict[str, Any]:
        return _wrap(self._svc.scan_mods, force)

    def get_full_state(self) -> dict[str, Any]:
        return _wrap(self._svc.get_full_state)

    # --- Enable / Disable / Load Order / Conflicts ---
    def set_mods_enabled(
        self, mod_keys: list[str], enabled: bool, include_bundle: bool = True
    ) -> dict[str, Any]:
        return _wrap(self._svc.set_mods_enabled, mod_keys, enabled, include_bundle)

    def set_load_order(self, ordered_enabled_keys: list[str]) -> dict[str, Any]:
        return _wrap(self._svc.set_load_order, ordered_enabled_keys)

    def resolve_conflict(self, action: str, winner_key: str, loser_key: str) -> dict[str, Any]:
        return _wrap(self._svc.resolve_conflict, action, winner_key, loser_key)

    def resolve_conflict_group(
        self, action: str, group_members: list[str], target_key: str
    ) -> dict[str, Any]:
        return _wrap(self._svc.resolve_conflict_group, action, group_members, target_key)

    def equip_in_slot(self, slot_id: str, mod_key: str, exclusive: bool = True) -> dict[str, Any]:
        return _wrap(self._svc.equip_in_slot, slot_id, mod_key, exclusive)

    def create_custom_slot(
        self, name: str, cn: str = "", exclusive: bool = False, color: str = "#6366f1"
    ) -> dict[str, Any]:
        return _wrap(self._svc.create_custom_slot, name, cn, exclusive, color)

    def delete_custom_slot(self, slot_id: str) -> dict[str, Any]:
        return _wrap(self._svc.delete_custom_slot, slot_id)

    def sync_slot_icons(self, force: bool = False) -> dict[str, Any]:
        return _wrap(self._svc.sync_slot_icons, force)

    def pick_slot_icon(self, slot_id: str) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            if self._window is None:
                raise RuntimeError("当前为纯浏览器模式，不支持本地图片选择器。")
            import webview

            picked = self._window.create_file_dialog(
                webview.FileDialog.OPEN,
                allow_multiple=False,
                file_types=("Image Files (*.png;*.jpg;*.jpeg;*.webp)", "All files (*.*)"),
            )
            if not picked:
                return {"cancelled": True}
            st = self._svc.set_slot_icon(slot_id, str(picked[0]))
            return {"state": st}

        return _wrap(_run)

    def restore_all_from_vault(self) -> dict[str, Any]:
        return _wrap(self._svc.restore_all_from_vault)

    def set_addonlist_lock(self, locked: bool) -> dict[str, Any]:
        return _wrap(self._svc.set_addonlist_lock, locked)

    # --- Metadata ---
    def update_mod_meta(self, mod_key: str, patch: dict[str, Any]) -> dict[str, Any]:
        return _wrap(self._svc.update_mod_meta, mod_key, patch)

    def batch_update_meta(self, mod_keys: list[str], patch: dict[str, Any]) -> dict[str, Any]:
        return _wrap(self._svc.batch_update_meta, mod_keys, patch)

    # --- VPK Inspector ---
    def inspect_mod(self, mod_key: str) -> dict[str, Any]:
        return _wrap(self._svc.inspect_mod, mod_key)

    def extract_vpk_entry(self, mod_key: str, entry_path: str) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            if self._window is None:
                raise RuntimeError("当前为纯浏览器模式，不支持原生保存对话框。")
            import webview

            fname = Path(entry_path).name
            dest = self._window.create_file_dialog(
                webview.FileDialog.SAVE,
                save_filename=fname,
            )
            if not dest:
                return {"cancelled": True}
            target = dest[0] if isinstance(dest, (list, tuple)) else str(dest)
            return self._svc.extract_vpk_entry(mod_key, entry_path, target)

        return _wrap(_run)

    # --- Steam Workshop ---
    def sync_workshop(
        self,
        mod_keys: list[str] | None = None,
        download_thumbs: bool = True,
        only_unsynced: bool = False,
    ) -> dict[str, Any]:
        return _wrap(self._svc.sync_workshop, mod_keys, download_thumbs, only_unsynced)

    def lookup_workshop_item(self, url_or_id: str) -> dict[str, Any]:
        return _wrap(self._svc.lookup_workshop_item, url_or_id)

    def fetch_workshop_collection(self, url_or_id: str, mode: str = "incremental") -> dict[str, Any]:
        return _wrap(self._svc.fetch_workshop_collection, url_or_id, mode)

    def remove_recent_collection(self, collection_id: str) -> dict[str, Any]:
        return _wrap(self._svc.remove_recent_collection, collection_id)

    def start_workshop_download(self, items: list[dict[str, Any]], auto_enable: bool = False) -> dict[str, Any]:
        return _wrap(self._svc.start_workshop_download, items, auto_enable)

    def get_download_status(self) -> dict[str, Any]:
        return _wrap(self._svc.get_download_status)

    def cancel_workshop_download(self) -> dict[str, Any]:
        return _wrap(self._svc.cancel_workshop_download)

    def open_steam_batch(self, workshop_ids: list[str]) -> dict[str, Any]:
        return _wrap(self._svc.open_steam_batch, workshop_ids)

    def create_profile_from_collection(self, name: str, workshop_ids: list[str]) -> dict[str, Any]:
        return _wrap(self._svc.create_profile_from_collection, name, workshop_ids)

    # --- Profiles & Versus Mode & Friend Share ---
    def save_profile(
        self,
        name: str,
        scope: str = "all",
        description: str = "",
        profile_id: str = "",
        enabled_keys: list[str] | None = None,
    ) -> dict[str, Any]:
        return _wrap(self._svc.save_profile, name, scope, description, profile_id, enabled_keys)

    def apply_profile(self, profile_id: str, scope_override: str | None = None) -> dict[str, Any]:
        return _wrap(self._svc.apply_profile, profile_id, scope_override)

    def delete_profile(self, profile_id: str) -> dict[str, Any]:
        return _wrap(self._svc.delete_profile, profile_id)

    def export_profile(self, profile_id: str) -> dict[str, Any]:
        return _wrap(self._svc.export_profile, profile_id)

    def save_profile_to_file(self, profile_id: str) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            exported = self._svc.export_profile(profile_id)
            if self._window is None:
                return exported
            import webview

            dest = self._window.create_file_dialog(
                webview.FileDialog.SAVE,
                save_filename=exported["filename"],
                file_types=("JSON Profile (*.json)", "All files (*.*)"),
            )
            if not dest:
                return {"cancelled": True}
            target = Path(dest[0] if isinstance(dest, (list, tuple)) else str(dest))
            target.write_text(exported["content"], encoding="utf-8")
            return {"saved_to": str(target)}

        return _wrap(_run)

    def import_profile(self, raw_json: str) -> dict[str, Any]:
        return _wrap(self._svc.import_profile, raw_json)

    def import_profile_from_file(self) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            if self._window is None:
                raise RuntimeError("当前为纯浏览器模式，请粘贴 JSON 导入。")
            import webview

            picked = self._window.create_file_dialog(
                webview.FileDialog.OPEN,
                allow_multiple=False,
                file_types=("JSON Profile (*.json)", "All files (*.*)"),
            )
            if not picked:
                return {"cancelled": True}
            content = Path(picked[0]).read_text(encoding="utf-8")
            return self._svc.import_profile(content)

        return _wrap(_run)

    def toggle_versus_mode(self, enable: bool) -> dict[str, Any]:
        return _wrap(self._svc.toggle_versus_mode, enable)

    def export_friend_share(self) -> dict[str, Any]:
        return _wrap(self._svc.export_friend_share)

    def diff_friend_share(self, raw_input: str) -> dict[str, Any]:
        return _wrap(self._svc.diff_friend_share, raw_input)

    def apply_friend_alignment(self, mode: str, matched_keys: list[str]) -> dict[str, Any]:
        return _wrap(self._svc.apply_friend_alignment, mode, matched_keys)

    # --- Diagnostics & Backups ---
    def get_diagnostics(self) -> dict[str, Any]:
        return _wrap(self._svc.get_diagnostics)

    def clean_orphans(self) -> dict[str, Any]:
        return _wrap(self._svc.clean_orphans)

    def clear_stale_thumbs(self) -> dict[str, Any]:
        return _wrap(self._svc.clear_stale_thumbs)

    def delete_mods(self, mod_keys: list[str]) -> dict[str, Any]:
        return _wrap(self._svc.delete_mods, mod_keys)

    def list_backups(self) -> dict[str, Any]:
        return _wrap(self._svc.list_backups)

    def restore_backup(self, filename: str) -> dict[str, Any]:
        return _wrap(self._svc.restore_backup, filename)

    # --- Native Dialogs, Import & Launch ---
    def pick_folder(self, setting_key: str) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            if self._window is None:
                raise RuntimeError("当前为纯浏览器模式，请手动输入目录路径。")
            import webview

            picked = self._window.create_file_dialog(webview.FileDialog.FOLDER)
            if not picked:
                return {"cancelled": True}
            folder = str(picked[0])
            if setting_key in ("l4d2_dir", "vault_dir"):
                res = self._svc.update_settings({setting_key: folder})
                return {"path": folder, **res}
            return {"path": folder}

        return _wrap(_run)

    def pick_external_tool(self) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            if self._window is None:
                raise RuntimeError("当前为纯浏览器模式，请手动输入路径。")
            import webview

            picked = self._window.create_file_dialog(
                webview.FileDialog.OPEN,
                allow_multiple=False,
                file_types=("Executable (*.exe)", "All files (*.*)"),
            )
            if not picked:
                return {"cancelled": True}
            tool_path = str(picked[0])
            res = self._svc.update_settings({"external_vpk_tool": tool_path})
            return {"path": tool_path, **res}

        return _wrap(_run)

    def pick_and_import_files(self) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            if self._window is None:
                raise RuntimeError("当前为纯浏览器模式，请将文件直接复制到 addons 目录。")
            import webview

            picked = self._window.create_file_dialog(
                webview.FileDialog.OPEN,
                allow_multiple=True,
                file_types=("L4D2 Mod Files (*.vpk;*.zip;*.7z)", "All files (*.*)"),
            )
            if not picked:
                return {"cancelled": True}
            return self._svc.import_files([str(p) for p in picked])

        return _wrap(_run)

    def import_files(self, paths: list[str]) -> dict[str, Any]:
        return _wrap(self._svc.import_files, paths)

    def launch_game(self, map_name: str = "") -> dict[str, Any]:
        return _wrap(self._svc.launch_game, map_name)

    def open_mod_location(self, mod_key: str) -> dict[str, Any]:
        return _wrap(self._svc.open_mod_location, mod_key)

    def open_mod_external(self, mod_key: str) -> dict[str, Any]:
        return _wrap(self._svc.open_mod_external, mod_key)

    def open_url(self, url: str) -> dict[str, Any]:
        return _wrap(self._svc.open_url, url)
