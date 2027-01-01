"""End-to-end integration tests for ModManagerService covering P0 + P1 + P2."""

from __future__ import annotations

from pathlib import Path
import zipfile

from l4d2_mm.service import ModManagerService
from tests.conftest import build_synthetic_vpk


def _setup_fake_l4d2(tmp_path: Path) -> tuple[Path, ModManagerService]:
    l4d2_dir = tmp_path / "Left 4 Dead 2" / "left4dead2"
    addons = l4d2_dir / "addons"
    ws = addons / "workshop"
    ws.mkdir(parents=True)

    # 1. Katana mod A (workshop) — conflicts with Katana mod B; includes Steam sibling cover .jpg
    build_synthetic_vpk(
        ws / "100001.vpk",
        {
            "addoninfo.txt": b'"AddonInfo" { addonTitle "Anime Katana" addonAuthor "A" }',
            "models/weapons/melee/v_katana.mdl": b"KATANA_A_DATA",
            "materials/models/katana/skin.vtf": b"SKIN_A",
        },
    )
    (ws / "100001.jpg").write_bytes(b"\xff\xd8\xff\xe0FAKE_JPEG_THUMBNAIL_BYTES")

    # 2. Katana mod B (local) — conflicts with Katana mod A on v_katana.mdl
    build_synthetic_vpk(
        addons / "tactical_katana.vpk",
        {
            "addoninfo.txt": b'"AddonInfo" { addonTitle "Tactical Katana" addonAuthor "B" }',
            "models/weapons/melee/v_katana.mdl": b"KATANA_B_DATA",
        },
    )

    # 3. Duplicate of Katana mod A installed locally (identical internal files)
    build_synthetic_vpk(
        addons / "anime_katana_copy.vpk",
        {
            "addoninfo.txt": b'"AddonInfo" { addonTitle "Anime Katana Local Copy" addonAuthor "A" }',
            "models/weapons/melee/v_katana.mdl": b"KATANA_A_DATA",
            "materials/models/katana/skin.vtf": b"SKIN_A",
        },
    )

    # 4 & 5. Multi-part custom campaign: Part 1 has maps/, Part 2 has only materials/
    build_synthetic_vpk(
        addons / "dark_island_part1.vpk",
        {
            "addoninfo.txt": b'"AddonInfo" { addonTitle "Dark Island Part 1" addonContent_Campaign 1 }',
            "maps/di_01_beach.bsp": b"BSP_DATA",
            "missions/dark_island.txt": b'"mission" { "DisplayTitle" "Dark Island" "modes" { "coop" { "1" { "Map" "di_01_beach" "DisplayName" "Beach" } } } }',
        },
    )
    build_synthetic_vpk(
        addons / "dark_island_part2.vpk",
        {
            "addoninfo.txt": b'"AddonInfo" { addonTitle "Dark Island Part 2" }',
            "materials/dark_island/sand.vtf": b"SAND_TEX",
        },
    )

    # 6. Zoey survivor mod (versus-safe visual mod)
    build_synthetic_vpk(
        ws / "200002.vpk",
        {
            "addoninfo.txt": b'"AddonInfo" { addonTitle "Zoey Cyber Outfit" }',
            "models/survivors/survivor_teenangst.mdl": b"ZOEY_MDL",
        },
    )

    # 7. VScript gameplay mod
    build_synthetic_vpk(
        addons / "admin_system.vpk",
        {
            "addoninfo.txt": b'"AddonInfo" { addonTitle "Admin System" }',
            "scripts/vscripts/admin_system.nut": b"// squirrel script",
        },
    )

    # Seed addonlist.txt with an orphan entry too
    (l4d2_dir / "addonlist.txt").write_text(
        '"AddonList"\r\n{\r\n'
        '\t"workshop\\100001.vpk"\t\t"1"\r\n'
        '\t"tactical_katana.vpk"\t\t"1"\r\n'
        '\t"anime_katana_copy.vpk"\t\t"0"\r\n'
        '\t"dark_island_part1.vpk"\t\t"1"\r\n'
        '\t"dark_island_part2.vpk"\t\t"1"\r\n'
        '\t"workshop\\200002.vpk"\t\t"1"\r\n'
        '\t"admin_system.vpk"\t\t"1"\r\n'
        '\t"deleted_ghost.vpk"\t\t"1"\r\n'
        '}\r\n',
        encoding="utf-8",
    )

    svc = ModManagerService(
        db_path=tmp_path / "data" / "manager.db",
        thumbs_dir=tmp_path / "data" / "thumbs",
        backups_dir=tmp_path / "data" / "backups",
    )
    svc.update_settings({"l4d2_dir": str(l4d2_dir), "vault_dir": str(tmp_path / "vault")})
    return l4d2_dir, svc


def test_full_manager_lifecycle(tmp_path: Path) -> None:
    l4d2_dir, svc = _setup_fake_l4d2(tmp_path)
    try:
        # 1. Initial scan & incremental cache verification
        r1 = svc.scan_mods(force=False)
        assert r1["scan_stats"]["total"] == 7
        assert r1["scan_stats"]["parsed"] == 7
        assert r1["scan_stats"]["cached"] == 0

        r2 = svc.scan_mods(force=False)
        assert r2["scan_stats"]["parsed"] == 0
        assert r2["scan_stats"]["cached"] == 7

        state = r2["state"]
        by_key = {m["mod_key"]: m for m in state["mods"]}

        # Auto-classification + sibling workshop .jpg cover + multi-part map resource promotion
        assert by_key["workshop/100001.vpk"]["category"] == "weapons"
        assert by_key["workshop/100001.vpk"]["subcategory"] == "melee"
        assert by_key["workshop/100001.vpk"]["thumb_file"].startswith("vpk_")
        assert by_key["workshop/200002.vpk"]["category"] == "survivors"
        assert by_key["workshop/200002.vpk"]["subcategory"] == "zoey"
        assert by_key["admin_system.vpk"]["has_vscript"] is True
        assert by_key["dark_island_part1.vpk"]["category"] == "maps"
        assert by_key["dark_island_part1.vpk"]["map_chapters"][0]["map"] == "di_01_beach"
        assert by_key["dark_island_part2.vpk"]["category"] == "maps"  # Promoted from textures!
        assert by_key["dark_island_part1.vpk"]["bundle_size"] == 2

        # 2. Bundle auto-toggle: disabling Part 1 disables Part 2 together
        st_b = svc.set_mods_enabled(["dark_island_part1.vpk"], False)
        b_map = {m["mod_key"]: m["enabled"] for m in st_b["mods"]}
        assert b_map["dark_island_part1.vpk"] is False
        assert b_map["dark_island_part2.vpk"] is False
        # Re-enable Part 1 -> Part 2 re-enables too
        st_b2 = svc.set_mods_enabled(["dark_island_part1.vpk"], True)
        b_map2 = {m["mod_key"]: m["enabled"] for m in st_b2["mods"]}
        assert b_map2["dark_island_part1.vpk"] is True
        assert b_map2["dark_island_part2.vpk"] is True

        # 3. Real-time conflict detection, Conflict Groups & priority swap
        pairs = st_b2["conflicts"]["pairs"]
        assert len(pairs) == 1
        assert pairs[0]["winner"] == "workshop/100001.vpk"
        assert pairs[0]["loser"] == "tactical_katana.vpk"
        assert "models/weapons/melee/v_katana.mdl" in pairs[0]["files"]
        assert st_b2["conflicts"]["group_count"] == 1
        assert "Katana" in st_b2["conflicts"]["groups"][0]["label"]

        # Slot Wall roster & exclusive wardrobe equip
        katana_slot = next(s for s in st_b2["slots"] if s["id"] == "katana")
        assert katana_slot["total"] == 3
        assert katana_slot["enabled"] == 2
        assert katana_slot["has_conflict"] is True

        st_excl = svc.equip_in_slot("katana", "tactical_katana.vpk", exclusive=True)
        katana_after = next(s for s in st_excl["slots"] if s["id"] == "katana")
        assert katana_after["enabled"] == 1
        assert katana_after["has_conflict"] is False
        assert st_excl["conflicts"]["group_count"] == 0

        # Custom slot create & delete
        cs_res = svc.create_custom_slot("我的最爱武器", exclusive=False)
        cs_id = cs_res["slot"]["id"]
        assert any(s["id"] == cs_id for s in cs_res["state"]["slots"])
        st_cs_del = svc.delete_custom_slot(cs_id)
        assert all(s["id"] != cs_id for s in st_cs_del["slots"])

        # Re-enable both katanas to test Conflict Group promote_top & swap
        svc.set_mods_enabled(["workshop/100001.vpk", "tactical_katana.vpk"], True, include_bundle=False)
        st_swapped = svc.resolve_conflict_group(
            "promote_top", ["workshop/100001.vpk", "tactical_katana.vpk"], "tactical_katana.vpk"
        )
        assert st_swapped["conflicts"]["pairs"][0]["winner"] == "tactical_katana.vpk"

        # 4. Zero-invasion metadata edit must NOT alter VPK bytes or mtime
        vpk_file = l4d2_dir / "addons" / "tactical_katana.vpk"
        before_bytes = vpk_file.read_bytes()
        st_meta = svc.update_mod_meta(
            "tactical_katana.vpk",
            {"custom_title": "我最爱的战术太刀", "tags": ["近战", "常驻"], "notes": "手感极佳"},
        )
        t_mod = next(m for m in st_meta["mods"] if m["mod_key"] == "tactical_katana.vpk")
        assert t_mod["display_title"] == "我最爱的战术太刀"
        assert "近战" in t_mod["tags"]
        assert vpk_file.read_bytes() == before_bytes

        # 5. Built-in VPK inspector
        insp = svc.inspect_mod("dark_island_part1.vpk")
        assert insp["entry_count"] == 3
        assert "Dark Island" in insp["addoninfo_raw"]
        assert len(insp["missions_raw"]) == 1

        # 6. Profiles (all_keep_maps & single-category) + JSON export/import
        p_res = svc.save_profile("主力配置", scope="all")
        prof_id = p_res["profile"]["id"]
        exported = svc.export_profile(prof_id)
        imp = svc.import_profile(exported["content"])
        assert imp["profile"]["name"] == "主力配置"

        # Disable everything, then re-apply profile
        svc.set_mods_enabled([m["mod_key"] for m in st_meta["mods"]], False, include_bundle=False)
        st_after_prof = svc.apply_profile(prof_id)
        assert "tactical_katana.vpk" in st_after_prof["enabled_order"]

        # 7. Versus Pure Mode snapshot & restore
        svc.update_mod_meta("workshop/200002.vpk", {"safe_for_versus": True})
        svc.update_mod_meta("admin_system.vpk", {"safe_for_versus": True})  # Should still be excluded due to vscript!
        st_vs = svc.toggle_versus_mode(True)
        assert st_vs["versus_active"] is True
        assert st_vs["enabled_order"] == ["workshop/200002.vpk"]

        st_vs_off = svc.toggle_versus_mode(False)
        assert st_vs_off["versus_active"] is False
        assert "tactical_katana.vpk" in st_vs_off["enabled_order"]
        assert "admin_system.vpk" in st_vs_off["enabled_order"]

        # 8. Friend Co-op Share & Diff (both compact share code and raw Workshop URLs)
        share = svc.export_friend_share()
        assert share["share_code"].startswith("L4D2MM1:")
        diff_code = svc.diff_friend_share(share["markdown"])
        assert len(diff_code["missing_local"]) == 0
        assert len(diff_code["common_enabled"]) == len(st_vs_off["enabled_order"])

        diff_urls = svc.diff_friend_share(
            "https://steamcommunity.com/sharedfiles/filedetails/?id=100001\n"
            "https://steamcommunity.com/sharedfiles/filedetails/?id=999999999"
        )
        assert len(diff_urls["missing_local"]) == 1
        assert diff_urls["missing_local"][0]["workshop_id"] == "999999999"
        assert len(diff_urls["common_enabled"]) == 1

        # 9. Health Diagnostics & orphan cleanup
        diag = svc.get_diagnostics()
        assert diag["summary"]["orphan_count"] == 1
        assert diag["summary"]["duplicate_groups"] == 1  # 100001.vpk & anime_katana_copy.vpk
        assert diag["summary"]["script_risk_count"] == 1

        clean_res = svc.clean_orphans()
        assert clean_res["removed"] == 1
        assert svc.get_diagnostics()["summary"]["orphan_count"] == 0

        # 10. Hard-isolation Vault mode & restore all
        svc.update_settings({"disable_mode": "vault"})
        st_vault = svc.set_mods_enabled(["admin_system.vpk"], False, include_bundle=False)
        admin_mod = next(m for m in st_vault["mods"] if m["mod_key"] == "admin_system.vpk")
        assert admin_mod["storage_location"] == "vault"
        assert not (l4d2_dir / "addons" / "admin_system.vpk").exists()
        assert (tmp_path / "vault" / "admin_system.vpk").is_file()

        rest = svc.restore_all_from_vault()
        assert rest["restored"] >= 1
        assert (l4d2_dir / "addons" / "admin_system.vpk").is_file()

        # 11. Import .zip containing a .vpk
        zip_src = tmp_path / "dropped_mod.zip"
        inner_vpk = build_synthetic_vpk(
            tmp_path / "new_pistol.vpk",
            {"addoninfo.txt": b'"AddonInfo" { addonTitle "New Deagle" }', "models/v_models/v_desert_eagle.mdl": b"DEAGLE"},
        )
        with zipfile.ZipFile(zip_src, "w") as zf:
            zf.write(inner_vpk, arcname="nested/new_pistol.vpk")

        imp_res = svc.import_files([str(zip_src)])
        assert "new_pistol.vpk" in imp_res["imported"]
        assert any(m["mod_key"] == "new_pistol.vpk" for m in imp_res["state"]["mods"])

        # 12. Direct-downloaded ws_<id>.vpk in addons/ (Steam-safe) still links workshop_id
        build_synthetic_vpk(
            l4d2_dir / "addons" / "ws_555666777.vpk",
            {"models/survivors/survivor_mechanic.mdl": b"ELLIS_MDL"},
        )
        scan_ws = svc.scan_mods(force=False)
        ws_loc = next(m for m in scan_ws["state"]["mods"] if m["mod_key"] == "ws_555666777.vpk")
        assert ws_loc["source"] == "local"
        assert ws_loc["workshop_id"] == "555666777"
        assert "ellis" in ws_loc["slots"]
    finally:
        svc.close()
