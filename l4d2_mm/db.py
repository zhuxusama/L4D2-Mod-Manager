"""SQLite persistence layer for L4D2 Mod Manager.

Stores indexed VPK metadata, internal file entries (for fast conflict checks &
file tree inspection), non-invasive user metadata (custom titles/tags/notes),
Steam Workshop cache, presets/profiles, and application settings.
"""

from __future__ import annotations

import json
from pathlib import Path
import sqlite3
import threading
import time
from typing import Any

from l4d2_mm.config import DEFAULT_SETTINGS

SCHEMA_SQL = """
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA synchronous = NORMAL;

CREATE TABLE IF NOT EXISTS mods (
    mod_key TEXT PRIMARY KEY,
    addonlist_key TEXT NOT NULL,
    filename TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'local',
    storage_location TEXT NOT NULL DEFAULT 'active',
    abs_path TEXT NOT NULL,
    workshop_id TEXT NOT NULL DEFAULT '',
    file_size INTEGER NOT NULL DEFAULT 0,
    mtime REAL NOT NULL DEFAULT 0,
    title TEXT NOT NULL DEFAULT '',
    author TEXT NOT NULL DEFAULT '',
    version TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    tagline TEXT NOT NULL DEFAULT '',
    auto_category TEXT NOT NULL DEFAULT 'other',
    auto_subcategory TEXT NOT NULL DEFAULT '',
    is_map INTEGER NOT NULL DEFAULT 0,
    map_chapters_json TEXT NOT NULL DEFAULT '[]',
    has_vscript INTEGER NOT NULL DEFAULT 0,
    has_weapon_script INTEGER NOT NULL DEFAULT 0,
    script_flags_json TEXT NOT NULL DEFAULT '[]',
    entry_count INTEGER NOT NULL DEFAULT 0,
    thumb_file TEXT NOT NULL DEFAULT '',
    content_hash TEXT NOT NULL DEFAULT '',
    bundle_auto_key TEXT NOT NULL DEFAULT '',
    parse_status TEXT NOT NULL DEFAULT 'ok',
    parse_error TEXT NOT NULL DEFAULT '',
    scanned_at REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS mod_entries (
    mod_key TEXT NOT NULL,
    entry_path TEXT NOT NULL,
    entry_size INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (mod_key, entry_path),
    FOREIGN KEY (mod_key) REFERENCES mods(mod_key) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_mod_entries_path ON mod_entries(entry_path);

CREATE TABLE IF NOT EXISTS mod_user_meta (
    mod_key TEXT PRIMARY KEY,
    custom_title TEXT NOT NULL DEFAULT '',
    custom_category TEXT NOT NULL DEFAULT '',
    custom_subcategory TEXT NOT NULL DEFAULT '',
    custom_slots_json TEXT NOT NULL DEFAULT '[]',
    notes TEXT NOT NULL DEFAULT '',
    favorite INTEGER NOT NULL DEFAULT 0,
    rating INTEGER NOT NULL DEFAULT 0,
    tags_json TEXT NOT NULL DEFAULT '[]',
    bundle_id TEXT NOT NULL DEFAULT '',
    safe_for_versus INTEGER NOT NULL DEFAULT 0,
    updated_at REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS custom_slots (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    cn TEXT NOT NULL DEFAULT '',
    tag TEXT NOT NULL DEFAULT '自定义',
    exclusive INTEGER NOT NULL DEFAULT 0,
    color TEXT NOT NULL DEFAULT '#6366f1',
    created_at REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS workshop_cache (
    workshop_id TEXT PRIMARY KEY,
    ws_title TEXT NOT NULL DEFAULT '',
    ws_author TEXT NOT NULL DEFAULT '',
    ws_author_id TEXT NOT NULL DEFAULT '',
    ws_preview_url TEXT NOT NULL DEFAULT '',
    ws_file_url TEXT NOT NULL DEFAULT '',
    ws_thumb_file TEXT NOT NULL DEFAULT '',
    ws_description TEXT NOT NULL DEFAULT '',
    ws_tags_json TEXT NOT NULL DEFAULT '[]',
    ws_children_json TEXT NOT NULL DEFAULT '[]',
    ws_updated_at INTEGER NOT NULL DEFAULT 0,
    ws_file_size INTEGER NOT NULL DEFAULT 0,
    ws_status TEXT NOT NULL DEFAULT 'ok',
    ws_subscriptions INTEGER NOT NULL DEFAULT 0,
    ws_favorited INTEGER NOT NULL DEFAULT 0,
    ws_views INTEGER NOT NULL DEFAULT 0,
    fetched_at REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS collection_cache (
    collection_id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    preview_url TEXT NOT NULL DEFAULT '',
    children_json TEXT NOT NULL DEFAULT '[]',
    fetched_at REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS profiles (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    scope TEXT NOT NULL DEFAULT 'all',
    enabled_keys_json TEXT NOT NULL DEFAULT '[]',
    is_system INTEGER NOT NULL DEFAULT 0,
    created_at REAL NOT NULL DEFAULT 0,
    updated_at REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL
);
"""


def _loads_safe(raw: str | None, fallback: Any) -> Any:
    if not raw:
        return fallback
    try:
        return json.loads(raw)
    except Exception:
        return fallback


class Database:
    """Thread-safe SQLite repository wrapper."""

    def __init__(self, db_path: str | Path) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        with self._lock:
            self._conn.executescript(SCHEMA_SQL)
            # Lightweight non-destructive schema migration for existing DBs
            cols = {
                r["name"]
                for r in self._conn.execute("PRAGMA table_info(mod_user_meta)").fetchall()
            }
            if "custom_slots_json" not in cols:
                self._conn.execute(
                    "ALTER TABLE mod_user_meta ADD COLUMN custom_slots_json TEXT NOT NULL DEFAULT '[]'"
                )
            ws_cols = {
                r["name"]
                for r in self._conn.execute("PRAGMA table_info(workshop_cache)").fetchall()
            }
            for col_name, col_def in (
                ("ws_file_url", "TEXT NOT NULL DEFAULT ''"),
                ("ws_status", "TEXT NOT NULL DEFAULT 'ok'"),
                ("ws_subscriptions", "INTEGER NOT NULL DEFAULT 0"),
                ("ws_favorited", "INTEGER NOT NULL DEFAULT 0"),
                ("ws_views", "INTEGER NOT NULL DEFAULT 0"),
            ):
                if col_name not in ws_cols:
                    self._conn.execute(f"ALTER TABLE workshop_cache ADD COLUMN {col_name} {col_def}")
            self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    # ------------------------------------------------------------------
    # Settings
    # ------------------------------------------------------------------
    def get_settings(self) -> dict[str, Any]:
        result = dict(DEFAULT_SETTINGS)
        with self._lock:
            rows = self._conn.execute("SELECT key, value_json FROM settings").fetchall()
        for r in rows:
            result[r["key"]] = _loads_safe(r["value_json"], result.get(r["key"]))
        return result

    def get_setting(self, key: str, default: Any = None) -> Any:
        with self._lock:
            row = self._conn.execute("SELECT value_json FROM settings WHERE key = ?", (key,)).fetchone()
        if row is None:
            return DEFAULT_SETTINGS.get(key, default)
        return _loads_safe(row["value_json"], DEFAULT_SETTINGS.get(key, default))

    def set_settings(self, updates: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            with self._conn:
                for k, v in updates.items():
                    self._conn.execute(
                        "INSERT INTO settings(key, value_json) VALUES (?, ?) "
                        "ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
                        (k, json.dumps(v, ensure_ascii=False)),
                    )
        return self.get_settings()

    # ------------------------------------------------------------------
    # Mods & Entries
    # ------------------------------------------------------------------
    def get_cached_stat_map(self) -> dict[str, dict[str, Any]]:
        """Return mod_key -> {abs_path, file_size, mtime, storage_location, parse_status}."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT mod_key, abs_path, file_size, mtime, storage_location, parse_status, thumb_file FROM mods"
            ).fetchall()
        return {r["mod_key"]: dict(r) for r in rows}

    def upsert_mod(self, mod_record: dict[str, Any], entries: list[tuple[str, int]] | None = None) -> None:
        cols = [
            "mod_key", "addonlist_key", "filename", "source", "storage_location", "abs_path",
            "workshop_id", "file_size", "mtime", "title", "author", "version", "description",
            "tagline", "auto_category", "auto_subcategory", "is_map", "map_chapters_json",
            "has_vscript", "has_weapon_script", "script_flags_json", "entry_count",
            "thumb_file", "content_hash", "bundle_auto_key", "parse_status", "parse_error", "scanned_at",
        ]
        placeholders = ", ".join(["?"] * len(cols))
        update_clause = ", ".join(f"{c} = excluded.{c}" for c in cols[1:])
        values = [mod_record[c] for c in cols]

        with self._lock:
            with self._conn:
                self._conn.execute(
                    f"INSERT INTO mods({', '.join(cols)}) VALUES ({placeholders}) "
                    f"ON CONFLICT(mod_key) DO UPDATE SET {update_clause}",
                    values,
                )
                if entries is not None:
                    mod_key = mod_record["mod_key"]
                    self._conn.execute("DELETE FROM mod_entries WHERE mod_key = ?", (mod_key,))
                    if entries:
                        self._conn.executemany(
                            "INSERT OR REPLACE INTO mod_entries(mod_key, entry_path, entry_size) VALUES (?, ?, ?)",
                            [(mod_key, p, sz) for p, sz in entries],
                        )

    def update_mod_location(self, mod_key: str, storage_location: str, abs_path: str) -> None:
        with self._lock:
            with self._conn:
                self._conn.execute(
                    "UPDATE mods SET storage_location = ?, abs_path = ? WHERE mod_key = ?",
                    (storage_location, abs_path, mod_key),
                )

    def update_mod_thumb(self, mod_key: str, thumb_file: str) -> None:
        with self._lock:
            with self._conn:
                self._conn.execute(
                    "UPDATE mods SET thumb_file = ? WHERE mod_key = ?",
                    (thumb_file, mod_key),
                )

    def update_mod_classification(
        self, mod_key: str, auto_category: str, auto_subcategory: str, bundle_auto_key: str
    ) -> None:
        with self._lock:
            with self._conn:
                self._conn.execute(
                    "UPDATE mods SET auto_category = ?, auto_subcategory = ?, bundle_auto_key = ? WHERE mod_key = ?",
                    (auto_category, auto_subcategory, bundle_auto_key, mod_key),
                )

    def remove_missing_mods(self, present_keys: set[str]) -> int:
        with self._lock:
            existing = {
                r["mod_key"] for r in self._conn.execute("SELECT mod_key FROM mods").fetchall()
            }
            to_delete = existing - present_keys
            if not to_delete:
                return 0
            with self._conn:
                self._conn.executemany(
                    "DELETE FROM mods WHERE mod_key = ?", [(k,) for k in to_delete]
                )
            return len(to_delete)

    def delete_mod(self, mod_key: str) -> None:
        with self._lock:
            with self._conn:
                self._conn.execute("DELETE FROM mods WHERE mod_key = ?", (mod_key,))

    def list_mods_joined(self) -> list[dict[str, Any]]:
        """Return all mods merged with user metadata and workshop cache."""
        sql = """
        SELECT
            m.*,
            u.custom_title, u.custom_category, u.custom_subcategory, u.custom_slots_json, u.notes,
            u.favorite, u.rating, u.tags_json, u.bundle_id, u.safe_for_versus,
            w.ws_title, w.ws_author, w.ws_author_id, w.ws_preview_url, w.ws_thumb_file,
            w.ws_description, w.ws_tags_json, w.ws_children_json, w.ws_updated_at,
            w.ws_status, w.ws_subscriptions, w.ws_favorited, w.ws_views, w.fetched_at
        FROM mods m
        LEFT JOIN mod_user_meta u ON m.mod_key = u.mod_key
        LEFT JOIN workshop_cache w ON m.workshop_id != '' AND m.workshop_id = w.workshop_id
        ORDER BY m.filename COLLATE NOCASE ASC
        """
        with self._lock:
            rows = self._conn.execute(sql).fetchall()

        results: list[dict[str, Any]] = []
        for r in rows:
            d = dict(r)
            custom_title = (d.get("custom_title") or "").strip()
            ws_title = (d.get("ws_title") or "").strip()
            vpk_title = (d.get("title") or "").strip()
            display_title = custom_title or ws_title or vpk_title or Path(d["filename"]).stem

            effective_category = (d.get("custom_category") or "").strip() or d["auto_category"] or "other"
            effective_subcategory = (
                (d.get("custom_subcategory") or "").strip()
                if (d.get("custom_category") or "").strip()
                else (d.get("custom_subcategory") or "").strip() or d["auto_subcategory"] or ""
            )
            thumb = (d.get("thumb_file") or "").strip() or (d.get("ws_thumb_file") or "").strip()
            effective_bundle = (d.get("bundle_id") or "").strip() or (d.get("bundle_auto_key") or "").strip()

            results.append(
                {
                    "mod_key": d["mod_key"],
                    "addonlist_key": d["addonlist_key"],
                    "filename": d["filename"],
                    "source": d["source"],
                    "storage_location": d["storage_location"],
                    "abs_path": d["abs_path"],
                    "workshop_id": d["workshop_id"] or "",
                    "file_size": d["file_size"],
                    "mtime": d["mtime"],
                    "vpk_title": vpk_title,
                    "ws_title": ws_title,
                    "custom_title": custom_title,
                    "display_title": display_title,
                    "author": (d.get("ws_author") or "").strip() or (d.get("author") or "").strip(),
                    "version": d["version"] or "",
                    "description": d["description"] or d.get("ws_description") or "",
                    "tagline": d["tagline"] or "",
                    "auto_category": d["auto_category"] or "other",
                    "auto_subcategory": d["auto_subcategory"] or "",
                    "custom_category": d.get("custom_category") or "",
                    "custom_subcategory": d.get("custom_subcategory") or "",
                    "custom_slots": _loads_safe(d.get("custom_slots_json"), []),
                    "category": effective_category,
                    "subcategory": effective_subcategory,
                    "is_map": bool(d["is_map"]),
                    "map_chapters": _loads_safe(d["map_chapters_json"], []),
                    "has_vscript": bool(d["has_vscript"]),
                    "has_weapon_script": bool(d["has_weapon_script"]),
                    "script_flags": _loads_safe(d["script_flags_json"], []),
                    "entry_count": d["entry_count"],
                    "thumb_file": thumb,
                    "content_hash": d["content_hash"] or "",
                    "bundle_auto_key": d["bundle_auto_key"] or "",
                    "bundle_id": d.get("bundle_id") or "",
                    "effective_bundle": effective_bundle,
                    "parse_status": d["parse_status"],
                    "parse_error": d["parse_error"] or "",
                    "notes": d.get("notes") or "",
                    "favorite": bool(d.get("favorite") or 0),
                    "rating": int(d.get("rating") or 0),
                    "tags": _loads_safe(d.get("tags_json"), []),
                    "safe_for_versus": bool(d.get("safe_for_versus") or 0),
                    "ws_preview_url": d.get("ws_preview_url") or "",
                    "ws_tags": _loads_safe(d.get("ws_tags_json"), []),
                    "ws_children": _loads_safe(d.get("ws_children_json"), []),
                    "ws_updated_at": int(d.get("ws_updated_at") or 0),
                    "ws_status": d.get("ws_status") or "",
                    "ws_subscriptions": int(d.get("ws_subscriptions") or 0),
                    "ws_favorited": int(d.get("ws_favorited") or 0),
                    "ws_views": int(d.get("ws_views") or 0),
                    "ws_fetched_at": float(d.get("fetched_at") or 0),
                }
            )
        return results

    def get_mod_entries(self, mod_key: str) -> list[tuple[str, int]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT entry_path, entry_size FROM mod_entries WHERE mod_key = ? ORDER BY entry_path ASC",
                (mod_key,),
            ).fetchall()
        return [(r["entry_path"], r["entry_size"]) for r in rows]

    def get_entries_for_mods(self, mod_keys: list[str]) -> dict[str, list[str]]:
        if not mod_keys:
            return {}
        result: dict[str, list[str]] = {k: [] for k in mod_keys}
        with self._lock:
            # SQLite parameter limit safety via chunking
            for i in range(0, len(mod_keys), 400):
                chunk = mod_keys[i : i + 400]
                placeholders = ", ".join(["?"] * len(chunk))
                rows = self._conn.execute(
                    f"SELECT mod_key, entry_path FROM mod_entries WHERE mod_key IN ({placeholders})",
                    chunk,
                ).fetchall()
                for r in rows:
                    result[r["mod_key"]].append(r["entry_path"])
        return result

    # ------------------------------------------------------------------
    # User Metadata (Zero-Invasion)
    # ------------------------------------------------------------------
    def upsert_user_meta(self, mod_key: str, patch: dict[str, Any]) -> None:
        now = time.time()
        with self._lock:
            existing_row = self._conn.execute(
                "SELECT * FROM mod_user_meta WHERE mod_key = ?", (mod_key,)
            ).fetchone()
            base = (
                dict(existing_row)
                if existing_row
                else {
                    "mod_key": mod_key,
                    "custom_title": "",
                    "custom_category": "",
                    "custom_subcategory": "",
                    "custom_slots_json": "[]",
                    "notes": "",
                    "favorite": 0,
                    "rating": 0,
                    "tags_json": "[]",
                    "bundle_id": "",
                    "safe_for_versus": 0,
                    "updated_at": now,
                }
            )
            if "custom_title" in patch:
                base["custom_title"] = str(patch["custom_title"] or "").strip()
            if "custom_category" in patch:
                base["custom_category"] = str(patch["custom_category"] or "").strip()
            if "custom_subcategory" in patch:
                base["custom_subcategory"] = str(patch["custom_subcategory"] or "").strip()
            if "custom_slots" in patch:
                clean_slots = [str(s).strip() for s in (patch["custom_slots"] or []) if str(s).strip()]
                base["custom_slots_json"] = json.dumps(clean_slots, ensure_ascii=False)
            if "notes" in patch:
                base["notes"] = str(patch["notes"] or "")
            if "favorite" in patch:
                base["favorite"] = 1 if patch["favorite"] else 0
            if "rating" in patch:
                base["rating"] = max(0, min(5, int(patch["rating"] or 0)))
            if "tags" in patch:
                clean_tags = sorted({str(t).strip() for t in (patch["tags"] or []) if str(t).strip()})
                base["tags_json"] = json.dumps(clean_tags, ensure_ascii=False)
            if "bundle_id" in patch:
                base["bundle_id"] = str(patch["bundle_id"] or "").strip()
            if "safe_for_versus" in patch:
                base["safe_for_versus"] = 1 if patch["safe_for_versus"] else 0
            base["updated_at"] = now

            with self._conn:
                self._conn.execute(
                    """
                    INSERT INTO mod_user_meta(
                        mod_key, custom_title, custom_category, custom_subcategory, custom_slots_json,
                        notes, favorite, rating, tags_json, bundle_id, safe_for_versus, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(mod_key) DO UPDATE SET
                        custom_title = excluded.custom_title,
                        custom_category = excluded.custom_category,
                        custom_subcategory = excluded.custom_subcategory,
                        custom_slots_json = excluded.custom_slots_json,
                        notes = excluded.notes,
                        favorite = excluded.favorite,
                        rating = excluded.rating,
                        tags_json = excluded.tags_json,
                        bundle_id = excluded.bundle_id,
                        safe_for_versus = excluded.safe_for_versus,
                        updated_at = excluded.updated_at
                    """,
                    (
                        base["mod_key"],
                        base["custom_title"],
                        base["custom_category"],
                        base["custom_subcategory"],
                        base.get("custom_slots_json", "[]"),
                        base["notes"],
                        base["favorite"],
                        base["rating"],
                        base["tags_json"],
                        base["bundle_id"],
                        base["safe_for_versus"],
                        base["updated_at"],
                    ),
                )

    # ------------------------------------------------------------------
    # Custom Slots
    # ------------------------------------------------------------------
    def list_custom_slots(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute("SELECT * FROM custom_slots ORDER BY created_at ASC").fetchall()
        return [
            {
                "id": r["id"],
                "group": "custom",
                "name": r["name"],
                "cn": r["cn"] or r["name"],
                "tag": r["tag"] or "自定义",
                "exclusive": bool(r["exclusive"]),
                "color": r["color"] or "#6366f1",
                "is_custom": True,
            }
            for r in rows
        ]

    def create_custom_slot(
        self, slot_id: str, name: str, cn: str = "", exclusive: bool = False, color: str = "#6366f1"
    ) -> dict[str, Any]:
        now = time.time()
        with self._lock:
            with self._conn:
                self._conn.execute(
                    """
                    INSERT INTO custom_slots(id, name, cn, tag, exclusive, color, created_at)
                    VALUES (?, ?, ?, '自定义', ?, ?, ?)
                    """,
                    (slot_id, name.strip(), (cn or name).strip(), 1 if exclusive else 0, color, now),
                )
        return {
            "id": slot_id,
            "group": "custom",
            "name": name.strip(),
            "cn": (cn or name).strip(),
            "tag": "自定义",
            "exclusive": exclusive,
            "color": color,
            "is_custom": True,
        }

    def delete_custom_slot(self, slot_id: str) -> None:
        with self._lock:
            with self._conn:
                self._conn.execute("DELETE FROM custom_slots WHERE id = ?", (slot_id,))

    def clear_stale_thumbs(self, thumbs_dir: Path) -> int:
        with self._lock:
            used = {
                r["thumb_file"]
                for r in self._conn.execute("SELECT thumb_file FROM mods WHERE thumb_file != ''").fetchall()
            }
            used.update(
                r["ws_thumb_file"]
                for r in self._conn.execute(
                    "SELECT ws_thumb_file FROM workshop_cache WHERE ws_thumb_file != ''"
                ).fetchall()
            )
        removed = 0
        if thumbs_dir.is_dir():
            for f in thumbs_dir.iterdir():
                if f.is_file() and f.name not in used:
                    try:
                        f.unlink()
                        removed += 1
                    except OSError:
                        pass
        return removed

    # ------------------------------------------------------------------
    # Workshop Cache
    # ------------------------------------------------------------------
    def upsert_workshop_items(self, items: list[dict[str, Any]]) -> None:
        now = time.time()
        with self._lock:
            with self._conn:
                for it in items:
                    self._conn.execute(
                        """
                        INSERT INTO workshop_cache(
                            workshop_id, ws_title, ws_author, ws_author_id, ws_preview_url, ws_file_url,
                            ws_thumb_file, ws_description, ws_tags_json, ws_children_json,
                            ws_updated_at, ws_file_size, ws_status, ws_subscriptions,
                            ws_favorited, ws_views, fetched_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT(workshop_id) DO UPDATE SET
                            ws_title = CASE WHEN excluded.ws_title != '' THEN excluded.ws_title ELSE workshop_cache.ws_title END,
                            ws_author = CASE WHEN excluded.ws_author != '' THEN excluded.ws_author ELSE workshop_cache.ws_author END,
                            ws_author_id = CASE WHEN excluded.ws_author_id != '' THEN excluded.ws_author_id ELSE workshop_cache.ws_author_id END,
                            ws_preview_url = CASE WHEN excluded.ws_preview_url != '' THEN excluded.ws_preview_url ELSE workshop_cache.ws_preview_url END,
                            ws_file_url = CASE WHEN excluded.ws_file_url != '' THEN excluded.ws_file_url ELSE workshop_cache.ws_file_url END,
                            ws_thumb_file = CASE WHEN excluded.ws_thumb_file != '' THEN excluded.ws_thumb_file ELSE workshop_cache.ws_thumb_file END,
                            ws_description = CASE WHEN excluded.ws_description != '' THEN excluded.ws_description ELSE workshop_cache.ws_description END,
                            ws_tags_json = CASE WHEN excluded.ws_status = 'ok' THEN excluded.ws_tags_json ELSE workshop_cache.ws_tags_json END,
                            ws_children_json = CASE WHEN excluded.ws_status = 'ok' THEN excluded.ws_children_json ELSE workshop_cache.ws_children_json END,
                            ws_updated_at = CASE WHEN excluded.ws_updated_at > 0 THEN excluded.ws_updated_at ELSE workshop_cache.ws_updated_at END,
                            ws_file_size = CASE WHEN excluded.ws_file_size > 0 THEN excluded.ws_file_size ELSE workshop_cache.ws_file_size END,
                            ws_status = excluded.ws_status,
                            ws_subscriptions = CASE WHEN excluded.ws_status = 'ok' THEN excluded.ws_subscriptions ELSE workshop_cache.ws_subscriptions END,
                            ws_favorited = CASE WHEN excluded.ws_status = 'ok' THEN excluded.ws_favorited ELSE workshop_cache.ws_favorited END,
                            ws_views = CASE WHEN excluded.ws_status = 'ok' THEN excluded.ws_views ELSE workshop_cache.ws_views END,
                            fetched_at = excluded.fetched_at
                        """,
                        (
                            str(it["workshop_id"]),
                            str(it.get("ws_title") or ""),
                            str(it.get("ws_author") or ""),
                            str(it.get("ws_author_id") or ""),
                            str(it.get("ws_preview_url") or ""),
                            str(it.get("ws_file_url") or it.get("file_url") or ""),
                            str(it.get("ws_thumb_file") or ""),
                            str(it.get("ws_description") or ""),
                            json.dumps(it.get("ws_tags") or [], ensure_ascii=False),
                            json.dumps(it.get("ws_children") or [], ensure_ascii=False),
                            int(it.get("ws_updated_at") or 0),
                            int(it.get("ws_file_size") or 0),
                            str(it.get("ws_status") or "ok"),
                            int(it.get("ws_subscriptions") or 0),
                            int(it.get("ws_favorited") or 0),
                            int(it.get("ws_views") or 0),
                            now,
                        ),
                    )

    def get_workshop_cache_map(self, workshop_ids: list[str]) -> dict[str, dict[str, Any]]:
        """Batch fetch cached Steam Workshop item metadata by ID."""
        clean = [str(w).strip() for w in workshop_ids if str(w).strip()]
        if not clean:
            return {}
        out: dict[str, dict[str, Any]] = {}
        with self._lock:
            for i in range(0, len(clean), 400):
                chunk = clean[i : i + 400]
                ph = ", ".join(["?"] * len(chunk))
                rows = self._conn.execute(
                    f"SELECT * FROM workshop_cache WHERE workshop_id IN ({ph})", chunk
                ).fetchall()
                for r in rows:
                    out[r["workshop_id"]] = {
                        "workshop_id": r["workshop_id"],
                        "ws_title": r["ws_title"],
                        "ws_author": r["ws_author"],
                        "ws_author_id": r["ws_author_id"],
                        "ws_preview_url": r["ws_preview_url"],
                        "ws_file_url": r["ws_file_url"],
                        "ws_thumb_file": r["ws_thumb_file"],
                        "ws_description": r["ws_description"],
                        "ws_tags": _loads_safe(r["ws_tags_json"], []),
                        "ws_children": _loads_safe(r["ws_children_json"], []),
                        "ws_updated_at": int(r["ws_updated_at"] or 0),
                        "ws_file_size": int(r["ws_file_size"] or 0),
                        "ws_status": r["ws_status"] or "ok",
                        "ws_subscriptions": int(r["ws_subscriptions"] or 0),
                        "ws_favorited": int(r["ws_favorited"] or 0),
                        "ws_views": int(r["ws_views"] or 0),
                        "fetched_at": float(r["fetched_at"] or 0),
                    }
        return out

    # ------------------------------------------------------------------
    # Collection Cache (for instant reopen & incremental diff refresh)
    # ------------------------------------------------------------------
    def get_collection_cache(self, collection_id: str) -> dict[str, Any] | None:
        with self._lock:
            r = self._conn.execute(
                "SELECT * FROM collection_cache WHERE collection_id = ?", (str(collection_id),)
            ).fetchone()
        if not r:
            return None
        return {
            "collection_id": r["collection_id"],
            "title": r["title"],
            "description": r["description"],
            "preview_url": r["preview_url"],
            "children": _loads_safe(r["children_json"], []),
            "fetched_at": float(r["fetched_at"] or 0),
        }

    def save_collection_cache(
        self,
        collection_id: str,
        title: str,
        description: str,
        preview_url: str,
        children: list[dict[str, Any]],
    ) -> None:
        now = time.time()
        with self._lock:
            with self._conn:
                self._conn.execute(
                    """
                    INSERT INTO collection_cache(collection_id, title, description, preview_url, children_json, fetched_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    ON CONFLICT(collection_id) DO UPDATE SET
                        title = excluded.title,
                        description = excluded.description,
                        preview_url = excluded.preview_url,
                        children_json = excluded.children_json,
                        fetched_at = excluded.fetched_at
                    """,
                    (
                        str(collection_id),
                        title,
                        description,
                        preview_url,
                        json.dumps(children, ensure_ascii=False),
                        now,
                    ),
                )

    def delete_collection_cache(self, collection_id: str) -> None:
        with self._lock:
            with self._conn:
                self._conn.execute(
                    "DELETE FROM collection_cache WHERE collection_id = ?", (str(collection_id),)
                )

    # ------------------------------------------------------------------
    # Profiles
    # ------------------------------------------------------------------
    def list_profiles(self, include_system: bool = False) -> list[dict[str, Any]]:
        sql = "SELECT * FROM profiles"
        if not include_system:
            sql += " WHERE is_system = 0"
        sql += " ORDER BY updated_at DESC"
        with self._lock:
            rows = self._conn.execute(sql).fetchall()
        return [
            {
                "id": r["id"],
                "name": r["name"],
                "description": r["description"],
                "scope": r["scope"],
                "enabled_keys": _loads_safe(r["enabled_keys_json"], []),
                "is_system": bool(r["is_system"]),
                "created_at": r["created_at"],
                "updated_at": r["updated_at"],
            }
            for r in rows
        ]

    def get_profile(self, profile_id: str) -> dict[str, Any] | None:
        with self._lock:
            r = self._conn.execute("SELECT * FROM profiles WHERE id = ?", (profile_id,)).fetchone()
        if not r:
            return None
        return {
            "id": r["id"],
            "name": r["name"],
            "description": r["description"],
            "scope": r["scope"],
            "enabled_keys": _loads_safe(r["enabled_keys_json"], []),
            "is_system": bool(r["is_system"]),
            "created_at": r["created_at"],
            "updated_at": r["updated_at"],
        }

    def save_profile(
        self,
        profile_id: str,
        name: str,
        enabled_keys: list[str],
        scope: str = "all",
        description: str = "",
        is_system: bool = False,
    ) -> dict[str, Any]:
        now = time.time()
        existing = self.get_profile(profile_id)
        created_at = existing["created_at"] if existing else now
        with self._lock:
            with self._conn:
                self._conn.execute(
                    """
                    INSERT INTO profiles(id, name, description, scope, enabled_keys_json, is_system, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(id) DO UPDATE SET
                        name = excluded.name,
                        description = excluded.description,
                        scope = excluded.scope,
                        enabled_keys_json = excluded.enabled_keys_json,
                        is_system = excluded.is_system,
                        updated_at = excluded.updated_at
                    """,
                    (
                        profile_id,
                        name.strip(),
                        description.strip(),
                        scope.strip() or "all",
                        json.dumps(enabled_keys, ensure_ascii=False),
                        1 if is_system else 0,
                        created_at,
                        now,
                    ),
                )
        return self.get_profile(profile_id)  # type: ignore[return-value]

    def delete_profile(self, profile_id: str) -> None:
        with self._lock:
            with self._conn:
                self._conn.execute("DELETE FROM profiles WHERE id = ?", (profile_id,))
