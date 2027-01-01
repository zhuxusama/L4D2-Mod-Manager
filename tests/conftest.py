"""Shared pytest fixtures and synthetic Valve VPK v1/v2 binary archive builder."""

from __future__ import annotations

from collections import defaultdict
from pathlib import Path
import struct
import zlib


def build_synthetic_vpk(
    dest: Path,
    files: dict[str, bytes],
    version: int = 2,
    preload_bytes_count: int = 0,
    path_encoding: str = "utf-8",
) -> Path:
    """Create a spec-compliant Valve VPK v1 or v2 file at *dest*."""
    dest.parent.mkdir(parents=True, exist_ok=True)

    # Group by ext -> dir -> name
    grouped: dict[str, dict[str, list[tuple[str, bytes]]]] = defaultdict(lambda: defaultdict(list))
    for rel_path, content in files.items():
        norm = rel_path.replace("\\", "/").lstrip("/")
        if "/" in norm:
            dir_part, fname = norm.rsplit("/", 1)
        else:
            dir_part, fname = " ", norm
        if "." in fname:
            stem, ext = fname.rsplit(".", 1)
        else:
            stem, ext = fname, " "
        grouped[ext][dir_part].append((stem, content))

    tree_chunks: list[bytes] = []
    data_chunks: list[bytes] = []
    data_offset = 0

    for ext, dirs in grouped.items():
        tree_chunks.append(ext.encode(path_encoding) + b"\x00")
        for dir_part, items in dirs.items():
            tree_chunks.append(dir_part.encode(path_encoding) + b"\x00")
            for stem, content in items:
                crc = zlib.crc32(content) & 0xFFFFFFFF
                pre_len = min(preload_bytes_count, len(content))
                preload_data = content[:pre_len]
                body_data = content[pre_len:]

                tree_chunks.append(stem.encode(path_encoding) + b"\x00")
                tree_chunks.append(
                    struct.pack(
                        "<IHHIIH",
                        crc,
                        pre_len,
                        0x7FFF,
                        data_offset,
                        len(body_data),
                        0xFFFF,
                    )
                )
                if preload_data:
                    tree_chunks.append(preload_data)
                if body_data:
                    data_chunks.append(body_data)
                    data_offset += len(body_data)
            tree_chunks.append(b"\x00")
        tree_chunks.append(b"\x00")
    tree_chunks.append(b"\x00")

    tree_bytes = b"".join(tree_chunks)
    body_bytes = b"".join(data_chunks)

    if version == 1:
        header = struct.pack("<III", 0x55AA1234, 1, len(tree_bytes))
    else:
        header = struct.pack("<IIIIIII", 0x55AA1234, 2, len(tree_bytes), len(body_bytes), 0, 0, 0)

    dest.write_bytes(header + tree_bytes + body_bytes)
    return dest
