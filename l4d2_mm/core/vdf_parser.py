"""Fault-tolerant Valve KeyValues (VDF) parser & serializer.

Handles all real-world Left 4 Dead 2 quirks:
- UTF-8 / UTF-8-SIG / UTF-16-LE / UTF-16-BE / GB18030 / Shift-JIS / CP1252 decoding
- Line comments (//) outside quotes without corrupting URLs (http://...)
- Block comments (/* ... */)
- Multi-line quoted strings (common in addonDescription)
- Unquoted keys/values and missing trailing braces in hand-edited addoninfo.txt
- Order-preserving flat KeyValues for addonlist.txt
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any


def decode_text_bytes(data: bytes) -> str:
    """Decode bytes from VDF/addoninfo/missions files with robust fallback."""
    if not data:
        return ""
    if data.startswith(b"\xff\xfe"):
        return data.decode("utf-16-le", errors="replace").lstrip("\ufeff")
    if data.startswith(b"\xfe\xff"):
        return data.decode("utf-16-be", errors="replace").lstrip("\ufeff")
    if data.startswith(b"\xef\xbb\xbf"):
        return data[3:].decode("utf-8", errors="replace")
    # Heuristic for BOM-less UTF-16-LE (many ASCII chars followed by NUL byte)
    if len(data) >= 4 and data[1] == 0 and data[3] == 0:
        try:
            return data.decode("utf-16-le")
        except UnicodeDecodeError:
            pass
    for enc in ("utf-8", "gb18030", "shift_jis", "cp1251", "cp1252"):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    return data.decode("latin-1", errors="replace")


@dataclass(slots=True)
class _Token:
    kind: str  # "STR", "LBRACE", "RBRACE"
    value: str


def _tokenize_vdf(text: str, allow_escapes: bool = False) -> list[_Token]:
    tokens: list[_Token] = []
    n = len(text)
    i = 0

    while i < n:
        ch = text[i]

        # Whitespace
        if ch in " \t\r\n\x00\ufeff":
            i += 1
            continue

        # Line comment //
        if ch == "/" and i + 1 < n and text[i + 1] == "/":
            i += 2
            while i < n and text[i] not in "\r\n":
                i += 1
            continue

        # Block comment /* ... */
        if ch == "/" and i + 1 < n and text[i + 1] == "*":
            i += 2
            while i + 1 < n and not (text[i] == "*" and text[i + 1] == "/"):
                i += 1
            i = min(i + 2, n)
            continue

        # Braces
        if ch == "{":
            tokens.append(_Token("LBRACE", "{"))
            i += 1
            continue
        if ch == "}":
            tokens.append(_Token("RBRACE", "}"))
            i += 1
            continue

        # Quoted string
        if ch == '"':
            i += 1
            buf: list[str] = []
            while i < n:
                c = text[i]
                if allow_escapes and c == "\\" and i + 1 < n:
                    nxt = text[i + 1]
                    if nxt == "n":
                        buf.append("\n")
                    elif nxt == "t":
                        buf.append("\t")
                    elif nxt in ('"', "\\"):
                        buf.append(nxt)
                    else:
                        buf.append(c)
                        buf.append(nxt)
                    i += 2
                    continue
                if c == '"':
                    i += 1
                    break
                buf.append(c)
                i += 1
            tokens.append(_Token("STR", "".join(buf)))
            continue

        # Unquoted token
        start = i
        while i < n:
            c = text[i]
            if c in ' \t\r\n{}"':
                break
            if c == "/" and i + 1 < n and text[i + 1] in ("/", "*"):
                break
            i += 1
        tokens.append(_Token("STR", text[start:i]))

    return tokens


def parse_vdf(text: str, allow_escapes: bool = False) -> dict[str, Any]:
    """Parse KeyValues text into a nested dict.

    Duplicate keys at the same level preserve the latest value unless both are
    dicts, in which case they are merged.
    """
    tokens = _tokenize_vdf(text, allow_escapes=allow_escapes)
    idx = 0
    total = len(tokens)

    def parse_block() -> dict[str, Any]:
        nonlocal idx
        obj: dict[str, Any] = {}
        while idx < total:
            tok = tokens[idx]
            if tok.kind == "RBRACE":
                idx += 1
                return obj
            if tok.kind != "STR":
                idx += 1
                continue
            key = tok.value
            idx += 1
            if idx >= total:
                obj[key] = ""
                break
            nxt = tokens[idx]
            if nxt.kind == "LBRACE":
                idx += 1
                val: Any = parse_block()
            elif nxt.kind == "STR":
                idx += 1
                val = nxt.value
            elif nxt.kind == "RBRACE":
                obj[key] = ""
                continue
            else:
                continue

            if key in obj and isinstance(obj[key], dict) and isinstance(val, dict):
                obj[key].update(val)
            else:
                obj[key] = val
        return obj

    return parse_block()


def parse_vdf_pairs(text: str) -> tuple[str, list[tuple[str, str]]]:
    """Parse a flat two-level KeyValues file like addonlist.txt while
    preserving exact key order and handling Windows backslash paths safely."""
    tokens = _tokenize_vdf(text, allow_escapes=False)
    root_name = "AddonList"
    pairs: list[tuple[str, str]] = []
    idx = 0
    total = len(tokens)

    # Locate first root block if present
    while idx < total:
        if tokens[idx].kind == "STR" and idx + 1 < total and tokens[idx + 1].kind == "LBRACE":
            root_name = tokens[idx].value
            idx += 2
            break
        idx += 1

    while idx < total:
        tok = tokens[idx]
        if tok.kind == "RBRACE":
            break
        if tok.kind == "STR" and idx + 1 < total and tokens[idx + 1].kind == "STR":
            pairs.append((tok.value, tokens[idx + 1].value))
            idx += 2
        else:
            idx += 1

    return root_name, pairs


def dump_vdf_pairs(root_name: str, pairs: list[tuple[str, str]]) -> str:
    """Serialize a flat KeyValues block in standard Valve L4D2 format."""
    lines = [f'"{root_name}"', "{"]
    for key, val in pairs:
        safe_key = key.replace('"', "")
        safe_val = str(val).replace('"', "")
        lines.append(f'\t"{safe_key}"\t\t"{safe_val}"')
    lines.append("}")
    lines.append("")
    return "\r\n".join(lines)


def get_ci(mapping: dict[str, Any], *keys: str, default: Any = None) -> Any:
    """Case-insensitive nested lookup across a parsed VDF dict."""
    current: Any = mapping
    for key in keys:
        if not isinstance(current, dict):
            return default
        target = key.lower()
        found = None
        for k, v in current.items():
            if k.lower() == target:
                found = v
                break
        if found is None:
            return default
        current = found
    return current


def parse_addoninfo(raw_bytes: bytes) -> dict[str, str]:
    """Extract normalized lowercase key->string fields from addoninfo.txt."""
    text = decode_text_bytes(raw_bytes)
    parsed = parse_vdf(text, allow_escapes=False)
    # Standard structure has outer "AddonInfo" { ... }
    inner = get_ci(parsed, "AddonInfo")
    source = inner if isinstance(inner, dict) else parsed

    result: dict[str, str] = {}
    for k, v in source.items():
        if isinstance(v, str):
            result[k.strip().lower()] = v.strip()
    return result


def parse_mission_info(raw_bytes: bytes) -> dict[str, Any]:
    """Extract campaign title, author, and ordered chapter map names from missions/*.txt."""
    text = decode_text_bytes(raw_bytes)
    parsed = parse_vdf(text, allow_escapes=False)
    mission = get_ci(parsed, "mission")
    if not isinstance(mission, dict):
        # Some missions wrap under another root name
        first_dict = next((v for v in parsed.values() if isinstance(v, dict)), None)
        mission = first_dict if isinstance(first_dict, dict) else parsed

    title = str(get_ci(mission, "DisplayTitle", default="") or get_ci(mission, "Name", default="") or "").strip()
    author = str(get_ci(mission, "Author", default="") or "").strip()
    chapters: list[dict[str, str]] = []
    seen_maps: set[str] = set()

    modes = get_ci(mission, "modes")
    if isinstance(modes, dict):
        # Prefer coop ordering first, then scan other modes if coop is absent
        ordered_modes: list[tuple[str, Any]] = []
        for mk, mv in modes.items():
            if mk.lower() == "coop":
                ordered_modes.insert(0, (mk, mv))
            else:
                ordered_modes.append((mk, mv))

        for _mode_name, mode_data in ordered_modes:
            if not isinstance(mode_data, dict):
                continue
            # Sort chapter keys numerically ("1", "2", ...)
            def _chap_key(item: tuple[str, Any]) -> tuple[int, str]:
                k = item[0]
                return (int(k), "") if k.isdigit() else (9999, k.lower())

            for _ck, cdata in sorted(mode_data.items(), key=_chap_key):
                if not isinstance(cdata, dict):
                    continue
                map_name = str(get_ci(cdata, "Map", default="") or "").strip()
                disp = str(get_ci(cdata, "DisplayName", default="") or map_name).strip()
                if map_name and map_name.lower() not in seen_maps:
                    seen_maps.add(map_name.lower())
                    chapters.append({"map": map_name, "name": disp})
            if chapters:
                break

    return {
        "title": title,
        "author": author,
        "chapters": chapters,
    }
