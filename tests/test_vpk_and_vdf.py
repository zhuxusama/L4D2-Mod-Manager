"""Unit tests for VPK v1/v2 parser, VDF parser, and addonlist.txt handling."""

from __future__ import annotations

from pathlib import Path

import pytest

from l4d2_mm.core.addonlist import AddonListManager, is_file_readonly
from l4d2_mm.core.vdf_parser import (
    decode_text_bytes,
    dump_vdf_pairs,
    parse_addoninfo,
    parse_mission_info,
    parse_vdf_pairs,
)
from l4d2_mm.core.vpk_reader import VPKArchive, VPKError, is_multi_archive_chunk
from tests.conftest import build_synthetic_vpk


def test_vpk_v1_and_v2_read_preload_and_hash(tmp_path: Path) -> None:
    sample_files = {
        "addoninfo.txt": b'"AddonInfo" { addonTitle "Test Katana" addonAuthor "Dev" }',
        "models/weapons/melee/v_katana.mdl": b"MDL_BINARY_PAYLOAD_" * 20,
        "materials/models/katana/blade.vtf": b"VTF_TEXTURE_DATA",
    }

    p1 = build_synthetic_vpk(tmp_path / "katana_v1.vpk", sample_files, version=1, preload_bytes_count=8)
    p2 = build_synthetic_vpk(tmp_path / "katana_v2.vpk", sample_files, version=2, preload_bytes_count=12)

    a1 = VPKArchive(p1)
    a2 = VPKArchive(p2)

    assert a1.version == 1
    assert a2.version == 2
    assert len(a1) == 3
    assert "models/weapons/melee/v_katana.mdl" in a1
    assert a1.read_entry_bytes("models/weapons/melee/v_katana.mdl") == sample_files["models/weapons/melee/v_katana.mdl"]
    assert a2.read_entry_bytes("materials/models/katana/blade.vtf") == sample_files["materials/models/katana/blade.vtf"]

    # Structural hash matches regardless of VPK v1/v2 or filename
    assert a1.compute_content_hash() == a2.compute_content_hash()

    # Tree building & single-file extraction
    tree = a2.build_tree_structure()
    assert tree["file_count"] == 3
    out_file = a2.extract_entry("materials/models/katana/blade.vtf", tmp_path / "extracted.vtf")
    assert out_file.read_bytes() == sample_files["materials/models/katana/blade.vtf"]


def test_vpk_gbk_paths_and_corrupt_error(tmp_path: Path) -> None:
    gbk_vpk = build_synthetic_vpk(
        tmp_path / "chinese_path.vpk",
        {"sound/中文语音/你好.wav": b"RIFFDATA"},
        version=2,
        path_encoding="gb18030",
    )
    arc = VPKArchive(gbk_vpk)
    assert "sound/中文语音/你好.wav" in arc

    bad = tmp_path / "corrupt.vpk"
    bad.write_bytes(b"NOT_A_VPK_HEADER_AT_ALL")
    with pytest.raises(VPKError):
        VPKArchive(bad)


def test_multi_archive_chunk_detection(tmp_path: Path) -> None:
    (tmp_path / "bigmap_dir.vpk").write_bytes(b"x")
    chunk = tmp_path / "bigmap_000.vpk"
    chunk.write_bytes(b"x")
    standalone = tmp_path / "solo_000.vpk"
    standalone.write_bytes(b"x")
    assert is_multi_archive_chunk(chunk) is True
    assert is_multi_archive_chunk(standalone) is False


def test_vdf_parser_url_comments_encodings_and_missions() -> None:
    raw = """
    // Top comment should be ignored
    "AddonInfo"
    {
        addonSteamAppID     550
        addonTitle          "中文战役 - 黑暗沼泽"
        addonAuthor         "Author // Not comment inside quotes"
        addonURL0           "https://steamcommunity.com/sharedfiles/filedetails/?id=123456" // trailing comment
        addonDescription    "第一行简介
第二行简介"
    }
    """
    # Test UTF-16-LE and GB18030 decoding
    info_utf16 = parse_addoninfo(raw.encode("utf-16"))
    info_gbk = parse_addoninfo(raw.encode("gb18030"))
    for info in (info_utf16, info_gbk):
        assert info["addontitle"] == "中文战役 - 黑暗沼泽"
        assert info["addonurl0"] == "https://steamcommunity.com/sharedfiles/filedetails/?id=123456"
        assert "第二行简介" in info["addondescription"]

    mission_txt = b"""
    "mission"
    {
        "Name" "Yama"
        "DisplayTitle" "Yama Campaign"
        "Author" "MapMaker"
        "modes"
        {
            "coop"
            {
                "2" { "Map" "l4d_yama_2" "DisplayName" "2. Temple" }
                "1" { "Map" "l4d_yama_1" "DisplayName" "1. Forest" }
            }
        }
    }
    """
    ms = parse_mission_info(mission_txt)
    assert ms["title"] == "Yama Campaign"
    assert [c["map"] for c in ms["chapters"]] == ["l4d_yama_1", "l4d_yama_2"]


def test_addonlist_read_write_lock_and_backups(tmp_path: Path) -> None:
    l4d2_dir = tmp_path / "left4dead2"
    l4d2_dir.mkdir()
    backups_dir = tmp_path / "backups"

    alm = AddonListManager(l4d2_dir, backups_dir)
    alm.write_entries([("workshop\\111111.vpk", True), ("local_mod.vpk", False)], lock_readonly=True)
    assert alm.is_locked() is True
    assert is_file_readonly(alm.path) is True

    # Ensure backslash format is preserved verbatim
    raw_text = decode_text_bytes(alm.path.read_bytes())
    assert '"workshop\\111111.vpk"' in raw_text

    # Rewriting while locked must unlock -> write -> re-lock atomically & create backup
    alm.write_entries([("local_mod.vpk", True), ("workshop\\111111.vpk", False)], lock_readonly=True)
    assert alm.is_locked() is True
    state, order = alm.read_state_map()
    assert order == ["local_mod.vpk", "workshop/111111.vpk"]
    assert state["local_mod.vpk"] is True
    assert state["workshop/111111.vpk"] is False

    backups = alm.list_backups()
    assert len(backups) == 1

    # Restore previous backup
    alm.restore_backup(backups[0]["filename"], keep_readonly=False)
    state2, order2 = alm.read_state_map()
    assert order2 == ["workshop/111111.vpk", "local_mod.vpk"]
    assert state2["workshop/111111.vpk"] is True

    # Cleanup readonly so tmp_path teardown succeeds cleanly
    alm.set_locked(False)
