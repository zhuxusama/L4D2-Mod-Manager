"""Zero-dependency local HTTP static + thumbnail + fallback JSON-RPC server.

Binds strictly to 127.0.0.1 on an ephemeral port so Edge WebView2 loads ES Modules
and lazy-cached JPEG thumbnails cleanly without CORS or base64 overhead.
"""

from __future__ import annotations

from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
from pathlib import Path
import threading
from typing import Any
from urllib.parse import unquote, urlparse

from l4d2_mm.config import UI_DIR


class LocalAssetServer:
    """Background ThreadingHTTPServer serving UI static assets, thumbnails, slot icons, and optional HTTP API."""

    def __init__(
        self,
        thumbs_dir: Path,
        slot_icons_dir: Path | None = None,
        api_bridge: Any | None = None,
        ui_dir: Path = UI_DIR,
    ) -> None:
        self.thumbs_dir = thumbs_dir.resolve()
        self.slot_icons_dir = (slot_icons_dir or (thumbs_dir.parent / "slot_icons")).resolve()
        self.ui_dir = ui_dir.resolve()
        self.api_bridge = api_bridge
        self._server: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None
        self.port: int = 0

    def start(self, port: int = 0) -> str:
        thumbs_dir = self.thumbs_dir
        slot_icons_dir = self.slot_icons_dir
        ui_dir = self.ui_dir
        api_bridge = self.api_bridge

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                return  # Keep console clean

            def _send_bytes(self, body: bytes, content_type: str, cache_seconds: int = 0) -> None:
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(body)))
                if cache_seconds > 0:
                    self.send_header("Cache-Control", f"public, max-age={cache_seconds}")
                else:
                    self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(body)

            def _send_json(self, payload: Any, status: HTTPStatus = HTTPStatus.OK) -> None:
                body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self) -> None:  # noqa: N802
                parsed = urlparse(self.path)
                req_path = unquote(parsed.path)

                if req_path.startswith("/thumbs/"):
                    fname = Path(req_path[len("/thumbs/") :]).name
                    target = (thumbs_dir / fname).resolve()
                    if target.parent == thumbs_dir and target.is_file():
                        mime, _ = mimetypes.guess_type(str(target))
                        self._send_bytes(target.read_bytes(), mime or "image/jpeg", cache_seconds=86400)
                        return
                    self.send_error(HTTPStatus.NOT_FOUND)
                    return

                if req_path.startswith("/slot-icons/"):
                    fname = Path(req_path[len("/slot-icons/") :]).name
                    target = (slot_icons_dir / fname).resolve()
                    if target.parent == slot_icons_dir and target.is_file():
                        mime, _ = mimetypes.guess_type(str(target))
                        self._send_bytes(target.read_bytes(), mime or "image/png", cache_seconds=86400)
                        return
                    self.send_error(HTTPStatus.NOT_FOUND)
                    return

                if req_path in ("", "/"):
                    req_path = "/index.html"
                rel = req_path.lstrip("/")
                target = (ui_dir / rel).resolve()
                try:
                    target.relative_to(ui_dir)
                except ValueError:
                    self.send_error(HTTPStatus.FORBIDDEN)
                    return

                if not target.is_file():
                    self.send_error(HTTPStatus.NOT_FOUND)
                    return

                mime, _ = mimetypes.guess_type(str(target))
                if target.suffix == ".js":
                    mime = "application/javascript; charset=utf-8"
                elif target.suffix == ".css":
                    mime = "text/css; charset=utf-8"
                elif target.suffix == ".html":
                    mime = "text/html; charset=utf-8"
                self._send_bytes(target.read_bytes(), mime or "application/octet-stream", cache_seconds=0)

            def do_POST(self) -> None:  # noqa: N802
                parsed = urlparse(self.path)
                if not parsed.path.startswith("/api/") or api_bridge is None:
                    self.send_error(HTTPStatus.NOT_FOUND)
                    return
                method_name = parsed.path[len("/api/") :].strip("/")
                if method_name.startswith("_") or not hasattr(api_bridge, method_name):
                    self._send_json({"ok": False, "error": f"Unknown API method: {method_name}"}, HTTPStatus.NOT_FOUND)
                    return

                length = int(self.headers.get("Content-Length", "0") or 0)
                raw = self.rfile.read(length) if length > 0 else b"{}"
                try:
                    kwargs = json.loads(raw.decode("utf-8")) if raw else {}
                    fn = getattr(api_bridge, method_name)
                    if isinstance(kwargs, dict):
                        res = fn(**kwargs)
                    elif isinstance(kwargs, list):
                        res = fn(*kwargs)
                    else:
                        res = fn()
                    self._send_json(res)
                except Exception as exc:
                    self._send_json({"ok": False, "error": str(exc)}, HTTPStatus.INTERNAL_SERVER_ERROR)

        self._server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
        self.port = self._server.server_address[1]
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True, name="l4d2-mm-http")
        self._thread.start()
        return f"http://127.0.0.1:{self.port}/"

    def stop(self) -> None:
        if self._server:
            self._server.shutdown()
            self._server.server_close()
            self._server = None
