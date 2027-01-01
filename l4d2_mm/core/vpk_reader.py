"""Zero-dependency pure-Python read-only Valve VPK v1/v2 parser.

Reads only the directory tree header (typically a few KB) without decompressing
or copying archive payloads, enabling millisecond-level indexing and structural
content hashing even for gigabyte-scale L4D2 map packs.
"""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
from pathlib import Path
import re
import struct
from typing import Iterator

VPK_SIGNATURE = 0x55AA1234
VPK_TERMINATOR = 0xFFFF
VPK_EMBEDDED_ARCHIVE = 0x7FFF

_HEADER_V1 = struct.Struct("<III")
_HEADER_V2 = struct.Struct("<IIIIIII")
_ENTRY_STRUCT = struct.Struct("<IHHIIH")

_MULTI_ARCHIVE_CHUNK_RE = re.compile(r"^(.+)_(\d{3})\.vpk$", re.IGNORECASE)


class VPKError(Exception):
    """Raised when a file is not a valid or readable VPK archive."""


@dataclass(frozen=True, slots=True)
class VPKEntry:
    """Metadata for a single file inside a VPK archive."""

    path: str            # Original normalized forward-slash path
    norm_path: str       # Lowercase forward-slash path for matching/conflicts
    crc: int
    preload_bytes: int
    preload_offset: int  # Absolute byte offset inside the directory VPK
    archive_index: int
    entry_offset: int
    entry_length: int

    @property
    def total_size(self) -> int:
        return self.preload_bytes + self.entry_length


def is_multi_archive_chunk(vpk_path: Path) -> bool:
    """Return True if *vpk_path* is a numbered data chunk (e.g. map_000.vpk)
    that belongs to a sibling *_dir.vpk archive."""
    m = _MULTI_ARCHIVE_CHUNK_RE.match(vpk_path.name)
    if not m:
        return False
    dir_candidate = vpk_path.with_name(f"{m.group(1)}_dir.vpk")
    return dir_candidate.is_file()


def _decode_path_segment(raw: bytes) -> str:
    if not raw:
        return ""
    for enc in ("utf-8", "gb18030", "cp1251", "shift_jis"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("latin-1", errors="replace")


def _read_cstring(buf: memoryview, offset: int) -> tuple[bytes, int]:
    """Read a NUL-terminated byte string from *buf* starting at *offset*."""
    n = len(buf)
    pos = offset
    while pos < n and buf[pos] != 0:
        pos += 1
    if pos >= n:
        raise VPKError("Unexpected EOF while reading NUL-terminated string in VPK tree")
    return bytes(buf[offset:pos]), pos + 1


class VPKArchive:
    """Read-only parser for Valve VPK v1 and v2 archives."""

    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)
        self.version: int = 0
        self.header_size: int = 0
        self.tree_size: int = 0
        self.entries: dict[str, VPKEntry] = {}  # norm_path -> VPKEntry
        self._parse_directory_tree()

    def _parse_directory_tree(self) -> None:
        if not self.path.is_file():
            raise VPKError(f"VPK file not found: {self.path}")

        file_size = self.path.stat().st_size
        if file_size < _HEADER_V1.size:
            raise VPKError(f"File too small to be a VPK ({file_size} bytes): {self.path.name}")

        with self.path.open("rb") as fh:
            head12 = fh.read(_HEADER_V1.size)
            sig, version, tree_size = _HEADER_V1.unpack(head12)
            if sig != VPK_SIGNATURE:
                raise VPKError(f"Invalid VPK signature 0x{sig:08x} in {self.path.name}")
            if version == 1:
                self.header_size = _HEADER_V1.size
            elif version == 2:
                if file_size < _HEADER_V2.size:
                    raise VPKError(f"Truncated VPK v2 header: {self.path.name}")
                fh.read(_HEADER_V2.size - _HEADER_V1.size)
                self.header_size = _HEADER_V2.size
            else:
                raise VPKError(f"Unsupported VPK version {version} in {self.path.name}")

            self.version = version
            self.tree_size = tree_size

            if self.header_size + tree_size > file_size:
                raise VPKError(
                    f"VPK tree size ({tree_size}) exceeds file size ({file_size}) in {self.path.name}"
                )

            tree_bytes = fh.read(tree_size)

        if len(tree_bytes) != tree_size:
            raise VPKError(f"Short read of VPK directory tree in {self.path.name}")

        mv = memoryview(tree_bytes)
        pos = 0
        tree_len = len(mv)
        base_offset = self.header_size
        entries = self.entries

        while pos < tree_len:
            ext_raw, pos = _read_cstring(mv, pos)
            if not ext_raw:
                break
            ext = _decode_path_segment(ext_raw)
            clean_ext = "" if ext == " " else ext

            while pos < tree_len:
                dir_raw, pos = _read_cstring(mv, pos)
                if not dir_raw:
                    break
                dir_str = _decode_path_segment(dir_raw)
                clean_dir = "" if dir_str == " " else dir_str.replace("\\", "/").strip("/")

                while pos < tree_len:
                    name_raw, pos = _read_cstring(mv, pos)
                    if not name_raw:
                        break
                    name_str = _decode_path_segment(name_raw)

                    if pos + _ENTRY_STRUCT.size > tree_len:
                        raise VPKError(f"Truncated VPK entry header in {self.path.name}")
                    crc, preload_bytes, archive_index, entry_offset, entry_length, terminator = (
                        _ENTRY_STRUCT.unpack_from(mv, pos)
                    )
                    pos += _ENTRY_STRUCT.size
                    if terminator != VPK_TERMINATOR:
                        raise VPKError(
                            f"Corrupt VPK entry terminator 0x{terminator:04x} in {self.path.name}"
                        )

                    preload_offset = base_offset + pos
                    pos += preload_bytes
                    if pos > tree_len:
                        raise VPKError(f"VPK preload data exceeds tree bounds in {self.path.name}")

                    filename = f"{name_str}.{clean_ext}" if clean_ext else name_str
                    full_path = f"{clean_dir}/{filename}" if clean_dir else filename
                    norm_path = full_path.lower()

                    entries[norm_path] = VPKEntry(
                        path=full_path,
                        norm_path=norm_path,
                        crc=crc,
                        preload_bytes=preload_bytes,
                        preload_offset=preload_offset,
                        archive_index=archive_index,
                        entry_offset=entry_offset,
                        entry_length=entry_length,
                    )

    def __len__(self) -> int:
        return len(self.entries)

    def __contains__(self, rel_path: str) -> bool:
        return rel_path.replace("\\", "/").lstrip("/").lower() in self.entries

    def __iter__(self) -> Iterator[VPKEntry]:
        return iter(self.entries.values())

    def get_entry(self, rel_path: str) -> VPKEntry | None:
        key = rel_path.replace("\\", "/").lstrip("/").lower()
        return self.entries.get(key)

    def _resolve_chunk_path(self, archive_index: int) -> Path:
        name = self.path.name
        if name.lower().endswith("_dir.vpk"):
            prefix = name[:-8]
        else:
            prefix = self.path.stem
        return self.path.with_name(f"{prefix}_{archive_index:03d}.vpk")

    def read_entry_bytes(self, rel_path_or_entry: str | VPKEntry) -> bytes:
        """Read full bytes of a single entry inside this VPK."""
        if isinstance(rel_path_or_entry, str):
            entry = self.get_entry(rel_path_or_entry)
            if entry is None:
                raise KeyError(f"Entry not found in {self.path.name}: {rel_path_or_entry}")
        else:
            entry = rel_path_or_entry

        chunks: list[bytes] = []
        if entry.preload_bytes > 0:
            with self.path.open("rb") as fh:
                fh.seek(entry.preload_offset)
                chunks.append(fh.read(entry.preload_bytes))

        if entry.entry_length > 0:
            if entry.archive_index == VPK_EMBEDDED_ARCHIVE:
                target_path = self.path
                target_offset = self.header_size + self.tree_size + entry.entry_offset
            else:
                target_path = self._resolve_chunk_path(entry.archive_index)
                target_offset = entry.entry_offset
            if not target_path.is_file():
                raise VPKError(f"Missing multi-volume VPK chunk: {target_path.name}")
            with target_path.open("rb") as fh:
                fh.seek(target_offset)
                chunks.append(fh.read(entry.entry_length))

        return b"".join(chunks)

    def extract_entry(self, rel_path: str, dest_path: str | Path) -> Path:
        """Extract a single internal entry to *dest_path*."""
        data = self.read_entry_bytes(rel_path)
        dest = Path(dest_path)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
        return dest

    def compute_content_hash(self) -> str:
        """Compute a fast structural SHA-1 fingerprint from internal paths, CRCs,
        and sizes (excluding volatile metadata like addoninfo.txt/addonimage.jpg).
        Identical mods from Workshop and local folders yield the same hash."""
        h = hashlib.sha1()
        meta_skip = {"addoninfo.txt", "addonimage.jpg", "addonimage.vtf"}
        significant = [
            e for e in self.entries.values() if e.norm_path not in meta_skip
        ]
        if not significant:
            significant = list(self.entries.values())
        significant.sort(key=lambda e: e.norm_path)
        for e in significant:
            h.update(f"{e.norm_path}|{e.crc:08x}|{e.total_size}\n".encode("utf-8"))
        return h.hexdigest()

    def build_tree_structure(self) -> dict:
        """Build a nested folder/file dict suitable for the UI file inspector."""
        root: dict = {"name": self.path.name, "type": "dir", "children": {}, "size": 0}
        for entry in self.entries.values():
            parts = entry.path.split("/")
            node = root
            for folder in parts[:-1]:
                children = node["children"]
                if folder not in children:
                    children[folder] = {
                        "name": folder,
                        "type": "dir",
                        "children": {},
                        "size": 0,
                    }
                node = children[folder]
            fname = parts[-1]
            node["children"][fname] = {
                "name": fname,
                "type": "file",
                "path": entry.path,
                "norm_path": entry.norm_path,
                "size": entry.total_size,
                "crc": f"{entry.crc:08x}",
            }

        def finalize(node: dict) -> dict:
            if node["type"] == "file":
                return node
            raw_children = [finalize(c) for c in node["children"].values()]
            raw_children.sort(key=lambda x: (0 if x["type"] == "dir" else 1, x["name"].lower()))
            total = sum(c["size"] for c in raw_children)
            return {
                "name": node["name"],
                "type": "dir",
                "size": total,
                "file_count": sum(1 if c["type"] == "file" else c["file_count"] for c in raw_children),
                "children": raw_children,
            }

        return finalize(root)
