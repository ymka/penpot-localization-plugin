"""Small local development server with CORS enabled for Penpot."""

from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Optional
from urllib.parse import unquote, urlsplit


ROOT = Path(__file__).resolve().parent / "plugin"
ASSETS = {"manifest.json", "plugin.js", "index.html", "ui.css", "ui.js", "icon.png"}


class PluginHTTPServer(ThreadingHTTPServer):
    """Loopback dev server that exits cleanly even with idle keep-alive sockets."""

    daemon_threads = True
    block_on_close = False


class PluginHandler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".css": "text/css; charset=utf-8",
        ".html": "text/html; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".png": "image/png",
    }

    # Never expose .git, local translation files, or directory listings.
    def _resolve_asset(self, raw_path: str) -> Optional[Path]:
        """Resolve an allowlisted non-symlink regular file under ROOT, or None."""
        path = unquote(urlsplit(raw_path).path)
        if not path.startswith("/"):
            return None
        name = path[1:]
        if name not in ASSETS:
            return None
        try:
            resolved_root = ROOT.resolve()
            candidate = ROOT / name
            if candidate.is_symlink() or not candidate.is_file():
                return None
            resolved_candidate = candidate.resolve()
        except (OSError, RuntimeError):
            return None
        if resolved_candidate != resolved_root / name:
            return None
        return resolved_candidate

    def send_head(self):
        if self._resolve_asset(self.path) is None:
            self.send_error(404, "Not found")
            return None
        return super().send_head()

    def translate_path(self, path):
        resolved = self._resolve_asset(path)
        return str(resolved) if resolved is not None else ""

    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Cross-Origin-Resource-Policy", "cross-origin")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def do_OPTIONS(self):
        if self._resolve_asset(self.path) is None:
            self.send_error(404, "Not found")
            return
        self.send_response(204)
        if (
            self.headers
            and self.headers.get("Access-Control-Request-Private-Network", "")
            .strip()
            .lower()
            == "true"
        ):
            self.send_header("Access-Control-Allow-Private-Network", "true")
        self.end_headers()


if __name__ == "__main__":
    url = "http://localhost:4400/manifest.json"
    print(f"Penpot plugin manifest: {url}", flush=True)
    with PluginHTTPServer(("127.0.0.1", 4400), PluginHandler) as server:
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            print("\nStopped.")
