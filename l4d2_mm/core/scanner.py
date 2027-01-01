"""Incremental VPK directory scanner, thumbnail extractor, and mission parser."""

from __future__ import annotations

from collections import defaultdict
import hashlib
import io
import json
from pathlib import Path
import re
import time
from typing import Any, Callable

from l4d2_mm.core.addonlist import canonical_mod_key, to_addonlist_key
from l4d2_mm.core.classifier import ModClassifier, extract_multipart_stem
from l4d2_mm.core.vdf_parser import parse_addoninfo, parse_mission_info
from l4d2_mm.core.vpk_reader import VPKArchive, VPKError, is_multi_archive_chunk
from l4d2_mm.db import Database

_WORKSHOP_ID_RE = re.compile(r"^(\d+)\.vpk$", re.IGNORECASE)
_LOCAL_WS_ID_RE = re.compile(r"^ws_(\d+)\.vpk$", re.IGNORECASE)

try:
    from PIL import Image  # type: ignore

    _HAS_PIL = True
except ImportError:
    _HAS_PIL = False


def _save_thumbnail(raw_bytes: bytes, dest_path: Path, max_dim: int = 420) -> str:
    """Save a resized JPEG thumbnail if Pillow is available, else write raw bytes."""
    if not raw_bytes:
        return ""
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    if _HAS_PIL:
        try:
            with Image.open(io.BytesIO(raw_bytes)) as img:
                if img.mode not in ("RGB", "L"):
                    img = img.convert("RGB")
                elif img.mode == "L":
                    img = img.convert("RGB")
                img.thumbnail((max_dim, max_dim))
                img.save(dest_path, format="JPEG", quality=82, optimize=True)
            return dest_path.name
        except Exception:
            pass
    # Raw fallback
    try:
        dest_path.write_bytes(raw_bytes)
        return dest_path.name
    except OSError:
        return ""


def _find_sibling_cover(vpk_path: Path, l4d2_path: Path, workshop_id: str) -> Path | None:
    """Locate Steam Workshop sibling cover image (<id>.jpg) or local sibling (<stem>.jpg/.png)."""
    candidates = [
        vpk_path.with_suffix(".jpg"),
        vpk_path.with_suffix(".jpeg"),
        vpk_path.with_suffix(".png"),
    ]
    if workshop_id:
        ws_dir = l4d2_path / "addons" / "workshop"
        candidates.extend(
            [
                ws_dir / f"{workshop_id}.jpg",
                ws_dir / f"{workshop_id}.jpeg",
                ws_dir / f"{workshop_id}.png",
            ]
        )
    for cand in candidates:
        try:
            if cand.is_file() and cand.stat().st_size > 0:
                return cand
        except OSError:
            continue
    return None


def _discover_vpk_files(l4d2_dir: Path, vault_dir: Path | None) -> list[dict[str, Any]]:
    """Collect all VPK files across active addons/ and optional isolation vault/."""
    discovered: dict[str, dict[str, Any]] = {}

    scan_roots: list[tuple[Path, str, str, str]] = [
        (l4d2_dir / "addons", "local", "active", ""),
        (l4d2_dir / "addons" / "workshop", "workshop", "active", "workshop/"),
    ]
    if vault_dir and vault_dir.is_dir():
        scan_roots.extend(
            [
                (vault_dir, "local", "vault", ""),
                (vault_dir / "workshop", "workshop", "vault", "workshop/"),
            ]
        )

    for folder, source, storage_loc, prefix in scan_roots:
        if not folder.is_dir():
            continue
        for vpk_path in sorted(folder.glob("*.vpk")):
            if not vpk_path.is_file():
                continue
            if is_multi_archive_chunk(vpk_path):
                continue

            rel = f"{prefix}{vpk_path.name}"
            mod_key = canonical_mod_key(rel)
            # Active copy wins if a hardlink exists in both active/ and vault/
            if mod_key in discovered and discovered[mod_key]["storage_location"] == "active":
                continue

            workshop_id = ""
            if source == "workshop":
                m = _WORKSHOP_ID_RE.match(vpk_path.name)
                if m:
                    workshop_id = m.group(1)
            else:
                m_loc = _LOCAL_WS_ID_RE.match(vpk_path.name)
                if m_loc:
                    workshop_id = m_loc.group(1)

            discovered[mod_key] = {
                "mod_key": mod_key,
                "addonlist_key": to_addonlist_key(rel),
                "filename": vpk_path.name,
                "source": source,
                "storage_location": storage_loc,
                "abs_path": str(vpk_path),
                "path_obj": vpk_path,
                "workshop_id": workshop_id,
            }

    return list(discovered.values())


class ModScanner:
    """Scan active + vaulted L4D2 VPK files with SQLite mtime+size incremental caching."""

    def __init__(
        self,
        db: Database,
        classifier: ModClassifier,
        thumbs_dir: Path,
    ) -> None:
        self.db = db
        self.classifier = classifier
        self.thumbs_dir = thumbs_dir

    def scan(
        self,
        l4d2_dir: str | Path,
        vault_dir: str | Path | None = None,
        force: bool = False,
        progress_cb: Callable[[int, int, str], None] | None = None,
    ) -> dict[str, Any]:
        t0 = time.perf_counter()
        l4d2_path = Path(l4d2_dir)
        vault_path = Path(vault_dir) if vault_dir else None

        files = _discover_vpk_files(l4d2_path, vault_path)
        cached = self.db.get_cached_stat_map()
        present_keys = {f["mod_key"] for f in files}

        total = len(files)
        parsed_count = 0
        cached_count = 0
        error_count = 0

        for idx, item in enumerate(files, start=1):
            mod_key = item["mod_key"]
            vpk_path: Path = item["path_obj"]

            try:
                st = vpk_path.stat()
            except OSError:
                continue

            prev = cached.get(mod_key)
            thumb_ok = (
                prev is not None
                and (not prev["thumb_file"] or (self.thumbs_dir / prev["thumb_file"]).is_file())
            )
            if (
                not force
                and prev is not None
                and prev["parse_status"] == "ok"
                and prev["file_size"] == st.st_size
                and abs(prev["mtime"] - st.st_mtime) < 0.01
                and thumb_ok
            ):
                if prev["storage_location"] != item["storage_location"] or prev["abs_path"] != item["abs_path"]:
                    self.db.update_mod_location(mod_key, item["storage_location"], item["abs_path"])
                # Backfill sibling Steam Workshop <id>.jpg cover if DB row had no thumbnail yet
                if not prev["thumb_file"]:
                    sib = _find_sibling_cover(vpk_path, l4d2_path, item["workshop_id"])
                    if sib is not None:
                        try:
                            thumb_id = hashlib.sha1(mod_key.encode("utf-8")).hexdigest()[:16]
                            tf = _save_thumbnail(sib.read_bytes(), self.thumbs_dir / f"vpk_{thumb_id}.jpg")
                            if tf:
                                self.db.update_mod_thumb(mod_key, tf)
                        except OSError:
                            pass
                cached_count += 1
                if progress_cb and (idx % 25 == 0 or idx == total):
                    progress_cb(idx, total, item["filename"])
                continue

            record, entries = self._parse_single_vpk(item, st.st_size, st.st_mtime, l4d2_path)
            self.db.upsert_mod(record, entries)
            if record["parse_status"] == "ok":
                parsed_count += 1
            else:
                error_count += 1

            if progress_cb:
                progress_cb(idx, total, item["filename"])

        removed_count = self.db.remove_missing_mods(present_keys)
        self._reconcile_multipart_bundles()

        elapsed_ms = int((time.perf_counter() - t0) * 1000)
        return {
            "total": total,
            "parsed": parsed_count,
            "cached": cached_count,
            "errors": error_count,
            "removed": removed_count,
            "elapsed_ms": elapsed_ms,
        }

    def _parse_single_vpk(
        self,
        item: dict[str, Any],
        file_size: int,
        mtime: float,
        l4d2_path: Path,
    ) -> tuple[dict[str, Any], list[tuple[str, int]]]:
        vpk_path: Path = item["path_obj"]
        now = time.time()
        base_record: dict[str, Any] = {
            "mod_key": item["mod_key"],
            "addonlist_key": item["addonlist_key"],
            "filename": item["filename"],
            "source": item["source"],
            "storage_location": item["storage_location"],
            "abs_path": item["abs_path"],
            "workshop_id": item["workshop_id"],
            "file_size": file_size,
            "mtime": mtime,
            "title": "",
            "author": "",
            "version": "",
            "description": "",
            "tagline": "",
            "auto_category": "other",
            "auto_subcategory": "",
            "is_map": 0,
            "map_chapters_json": "[]",
            "has_vscript": 0,
            "has_weapon_script": 0,
            "script_flags_json": "[]",
            "entry_count": 0,
            "thumb_file": "",
            "content_hash": "",
            "bundle_auto_key": "",
            "parse_status": "ok",
            "parse_error": "",
            "scanned_at": now,
        }

        try:
            arc = VPKArchive(vpk_path)
        except (VPKError, OSError) as exc:
            base_record["parse_status"] = "error"
            base_record["parse_error"] = str(exc)
            return base_record, []

        entries = [(e.norm_path, e.total_size) for e in arc]
        entry_paths = [p for p, _ in entries]

        # 1. addoninfo.txt
        addoninfo: dict[str, str] = {}
        info_entry = arc.get_entry("addoninfo.txt")
        if info_entry is not None:
            try:
                addoninfo = parse_addoninfo(arc.read_entry_bytes(info_entry))
            except Exception:
                addoninfo = {}

        # 2. missions/*.txt for map campaigns & chapters
        chapters: list[dict[str, str]] = []
        mission_title = ""
        mission_author = ""
        mission_entries = [
            e for e in arc if e.norm_path.startswith("missions/") and e.norm_path.endswith(".txt")
        ]
        for me in mission_entries:
            try:
                m_info = parse_mission_info(arc.read_entry_bytes(me))
                if not mission_title and m_info["title"]:
                    mission_title = m_info["title"]
                if not mission_author and m_info["author"]:
                    mission_author = m_info["author"]
                for ch in m_info["chapters"]:
                    if all(existing["map"].lower() != ch["map"].lower() for existing in chapters):
                        chapters.append(ch)
            except Exception:
                continue

        # Fallback chapter list directly from maps/*.bsp if no missions/*.txt
        if not chapters:
            bsp_maps = sorted(
                Path(p).stem for p in entry_paths if p.startswith("maps/") and p.endswith(".bsp")
            )
            chapters = [{"map": m, "name": m} for m in bsp_maps]

        # 3. Thumbnail extraction: prefer embedded addonimage, fallback to Steam sibling <id>.jpg
        thumb_file = ""
        thumb_id = hashlib.sha1(item["mod_key"].encode("utf-8")).hexdigest()[:16]
        img_entry = arc.get_entry("addonimage.jpg") or arc.get_entry("addonimage.png")
        if img_entry is not None and img_entry.total_size > 0:
            try:
                raw_img = arc.read_entry_bytes(img_entry)
                thumb_file = _save_thumbnail(raw_img, self.thumbs_dir / f"vpk_{thumb_id}.jpg")
            except Exception:
                thumb_file = ""
        if not thumb_file:
            sib = _find_sibling_cover(vpk_path, l4d2_path, item["workshop_id"])
            if sib is not None:
                try:
                    thumb_file = _save_thumbnail(sib.read_bytes(), self.thumbs_dir / f"vpk_{thumb_id}.jpg")
                except Exception:
                    thumb_file = ""

        # 4. Classification & multi-part stem
        cls = self.classifier.classify(
            entry_paths=entry_paths,
            addoninfo=addoninfo,
            has_missions=bool(mission_entries),
        )

        title = addoninfo.get("addontitle") or mission_title or ""
        author = addoninfo.get("addonauthor") or mission_author or ""
        bundle_stem = extract_multipart_stem(title) or extract_multipart_stem(item["filename"]) or ""

        base_record.update(
            {
                "title": title,
                "author": author,
                "version": addoninfo.get("addonversion", ""),
                "description": addoninfo.get("addondescription", ""),
                "tagline": addoninfo.get("addontagline", ""),
                "auto_category": cls["category"],
                "auto_subcategory": cls["subcategory"],
                "is_map": 1 if cls["is_map"] else 0,
                "map_chapters_json": json.dumps(chapters, ensure_ascii=False),
                "has_vscript": 1 if cls["has_vscript"] else 0,
                "has_weapon_script": 1 if cls["has_weapon_script"] else 0,
                "script_flags_json": json.dumps(cls["script_flags"], ensure_ascii=False),
                "entry_count": len(entries),
                "thumb_file": thumb_file,
                "content_hash": arc.compute_content_hash(),
                "bundle_auto_key": bundle_stem,
            }
        )
        return base_record, entries

    def _reconcile_multipart_bundles(self) -> None:
        """Promote companion resource VPKs (e.g. 'Campaign Part 2' containing only materials/models)
        into the 'maps' category when another sibling in the same multi-part bundle is a map."""
        mods = self.db.list_mods_joined()
        groups: dict[str, list[dict[str, Any]]] = defaultdict(list)

        for m in mods:
            stem = m["bundle_auto_key"] or extract_multipart_stem(m["display_title"]) or ""
            if stem:
                groups[stem].append(m)

        # Also group by Steam Workshop parent->children dependencies if synced
        ws_map = {m["workshop_id"]: m for m in mods if m["workshop_id"]}
        for m in mods:
            children = m.get("ws_children") or []
            if len(children) >= 1 and m["workshop_id"]:
                matched = [m] + [ws_map[str(cid)] for cid in children if str(cid) in ws_map]
                if len(matched) >= 2:
                    bkey = f"wsbundle:{m['workshop_id']}"
                    groups[bkey].extend(matched)

        for bkey, members in groups.items():
            # Deduplicate members
            uniq = {m["mod_key"]: m for m in members}
            if len(uniq) < 2:
                continue
            has_map_member = any(m["is_map"] or m["auto_category"] == "maps" for m in uniq.values())
            for m in uniq.values():
                new_cat = "maps" if has_map_member else m["auto_category"]
                new_sub = "campaign" if (has_map_member and m["auto_category"] != "maps") else m["auto_subcategory"]
                if m["bundle_auto_key"] != bkey or m["auto_category"] != new_cat:
                    self.db.update_mod_classification(m["mod_key"], new_cat, new_sub, bkey)
