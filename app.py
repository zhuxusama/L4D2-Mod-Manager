"""Desktop entrypoint for L4D2 Mod Manager.

Usage:
    python app.py              # Launch native lightweight desktop window (Edge WebView2)
    python app.py --web        # Launch in default browser (debug / fallback mode)
    python app.py --debug      # Launch desktop window with DevTools enabled
"""

from __future__ import annotations

import argparse
import ctypes
import json
import os
import sys
import threading
import webbrowser
from pathlib import Path

from l4d2_mm import __app_name__, __version__
from l4d2_mm.api.bridge import ApiBridge
from l4d2_mm.config import UI_DIR
from l4d2_mm.server import LocalAssetServer
from l4d2_mm.service import ModManagerService


def _attach_file_drop_handler(window, service: ModManagerService) -> None:
    """Enable native Windows Explorer drag-and-drop (.vpk / .zip / .7z) onto the desktop window."""
    try:
        from webview.dom import DOMEventHandler
    except Exception:
        return

    def on_drag(e):  # noqa: ANN001
        return None

    def on_drop(e):  # noqa: ANN001
        files = (e.get("dataTransfer") or {}).get("files") or []
        paths = [
            f.get("pywebviewFullPath")
            for f in files
            if isinstance(f, dict) and f.get("pywebviewFullPath")
        ]
        if not paths:
            return

        def _worker() -> None:
            try:
                res = service.import_files(paths)
                payload = json.dumps({"ok": True, "data": res}, ensure_ascii=False)
            except Exception as exc:
                payload = json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False)
            try:
                window.evaluate_js(f"window.__onNativeFileDrop && window.__onNativeFileDrop({payload});")
            except Exception:
                pass

        threading.Thread(target=_worker, daemon=True).start()

    # IMPORTANT: Only attach Python DOMEventHandler on 'drop' (fires once on OS file release).
    # Never attach Python handlers to dragenter/dragover — continuous dragover IPC floods
    # WebView2's UI thread and freezes the window! dragover prevention is handled purely in JS.
    try:
        doc = window.dom.document
        doc.events.drop += DOMEventHandler(on_drop, prevent_default=True, stop_propagation=False)
    except Exception:
        pass


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=f"{__app_name__} v{__version__}")
    parser.add_argument("--web", action="store_true", help="Open in system web browser instead of desktop window")
    parser.add_argument("--port", type=int, default=0, help="Local HTTP asset server port (0 = auto)")
    parser.add_argument("--debug", action="store_true", help="Enable WebView DevTools")
    parser.add_argument("--smoke-test", action="store_true", help="Auto-close desktop window after load check")
    args = parser.parse_args(argv)

    service = ModManagerService()
    bridge = ApiBridge(service)
    server = LocalAssetServer(service.thumbs_dir, slot_icons_dir=service.slot_icons_dir, api_bridge=bridge)
    url = server.start(port=args.port)

    if args.web:
        print(f"[{__app_name__}] Web mode running at {url} (Ctrl+C to stop)")
        webbrowser.open(url)
        try:
            threading.Event().wait()
        except KeyboardInterrupt:
            pass
        finally:
            server.stop()
            service.close()
        return 0

    if os.name == "nt":
        try:
            ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("zhuxusama.L4D2ModManager.1")
        except Exception:
            pass

    import webview

    icon_file = UI_DIR / "assets" / "app.ico"
    icon_arg = str(icon_file) if icon_file.is_file() else None

    window = webview.create_window(
        title=f"{__app_name__} v{__version__}",
        url=url,
        js_api=bridge,
        width=1360,
        height=860,
        min_size=(1020, 660),
        background_color="#0e1116",
        text_select=True,
    )
    bridge.bind_window(window)

    def _on_loaded() -> None:
        _attach_file_drop_handler(window, service)
        if args.smoke_test:
            def _auto_close() -> None:
                import time

                time.sleep(1.5)
                try:
                    title = window.evaluate_js("document.title")
                    root_ok = window.evaluate_js("Boolean(document.getElementById('app-root'))")
                    print(f"[SMOKE_OK] title={title!r} root_ok={root_ok}")
                finally:
                    window.destroy()

            threading.Thread(target=_auto_close, daemon=True).start()

    window.events.loaded += _on_loaded

    try:
        webview.start(debug=args.debug, icon=icon_arg)
    finally:
        server.stop()
        service.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
