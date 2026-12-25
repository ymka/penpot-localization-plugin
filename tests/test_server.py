"""Exercise HTTP request handling without opening a network socket."""
from contextlib import ExitStack
from http.server import ThreadingHTTPServer
import io
import mimetypes
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server import PluginHandler, PluginHTTPServer, ROOT


EXPECTED_MIME_TYPES = {
    "manifest.json": b"application/json; charset=utf-8",
    "plugin.js": b"text/javascript; charset=utf-8",
    "index.html": b"text/html; charset=utf-8",
    "ui.css": b"text/css; charset=utf-8",
    "ui.js": b"text/javascript; charset=utf-8",
    "icon.png": b"image/png",
}


class Connection:
    def __init__(self, request):
        self.input = io.BytesIO(request)
        self.output = bytearray()

    def makefile(self, *args):
        return self.input

    def sendall(self, data):
        self.output.extend(data)


class QuietHandler(PluginHandler):
    def log_message(self, *args):
        pass


def request(path, method="GET", headers=None):
    header_lines = "".join(
        f"{name}: {value}\r\n" for name, value in (headers or {}).items()
    )
    raw = f"{method} {path} HTTP/1.0\r\n{header_lines}\r\n".encode()
    connection = Connection(raw)
    QuietHandler(connection, ("127.0.0.1", 1234), object())
    response_headers, body = bytes(connection.output).split(b"\r\n\r\n", 1)
    return response_headers, body


class ServerTests(unittest.TestCase):
    def test_runtime_assets_and_query_strings(self):
        plugin_directory = Path(__file__).resolve().parents[1] / "plugin"
        for asset, expected_mime in EXPECTED_MIME_TYPES.items():
            with self.subTest(asset=asset):
                headers, body = request(f"/{asset}?v=123")
                self.assertIn(b"200 OK", headers)
                self.assertIn(b"Content-type: " + expected_mime, headers)
                self.assertIn(b"Access-Control-Allow-Origin: *", headers)
                self.assertIn(
                    b"Access-Control-Allow-Methods: GET, HEAD, OPTIONS", headers
                )
                self.assertIn(b"Cache-Control: no-store", headers)
                self.assertIn(b"Cross-Origin-Resource-Policy: cross-origin", headers)
                self.assertIn(b"Referrer-Policy: no-referrer", headers)
                self.assertIn(b"X-Content-Type-Options: nosniff", headers)
                self.assertEqual(body, (plugin_directory / asset).read_bytes())
        for query in ("theme=dark", "theme=light"):
            with self.subTest(query=query):
                headers, body = request(f"/index.html?{query}")
                self.assertIn(b"200 OK", headers)
                self.assertIn(b"Content-type: text/html; charset=utf-8", headers)
                self.assertEqual(body, (plugin_directory / "index.html").read_bytes())

    def test_explicit_mime_types_override_platform_mimetypes(self):
        with ExitStack() as stack:
            stack.enter_context(
                patch.object(mimetypes, "guess_type", return_value=("text/plain", None))
            )
            if hasattr(mimetypes, "guess_file_type"):
                stack.enter_context(
                    patch.object(
                        mimetypes, "guess_file_type", return_value=("text/plain", None)
                    )
                )
            for asset, expected_mime in EXPECTED_MIME_TYPES.items():
                with self.subTest(asset=asset):
                    headers, _ = request(f"/{asset}")
                    self.assertIn(b"200 OK", headers)
                    self.assertIn(b"Content-type: " + expected_mime, headers)

    def test_private_paths_and_directory_listing_are_denied(self):
        disallowed_paths = (
            "/",
            "/plugin/",
            "/plugin/manifest.json",
            "/.git/config",
            "/.agents/hooks.json",
            "/.env",
            "/LICENSE",
            "/PRIVACY.md",
            "/README.md",
            "/docs/hub/SUBMISSION.md",
            "/docs/hub/cover.png",
            "/docs/hub/sample-translations.json",
            "/server.py",
            "/translations.local.json",
            "/translations.json",
            "/translations.json?v=123",
            "/../manifest.json",
            "/%2e%2e/manifest.json",
            "/%2egit/config",
        )
        for path in disallowed_paths:
            for method, req_headers in (
                ("GET", None),
                ("HEAD", None),
                ("OPTIONS", None),
                ("OPTIONS", {"Access-Control-Request-Private-Network": "true"}),
            ):
                with self.subTest(path=path, method=method, headers=req_headers):
                    headers, _ = request(path, method=method, headers=req_headers)
                    self.assertIn(b"404 Not found", headers)
                    self.assertNotIn(
                        b"Access-Control-Allow-Private-Network: true", headers
                    )

    def test_symlinked_asset_is_denied_while_sibling_regular_file_is_served(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            private = root / "private.json"
            private.write_text("secret", encoding="utf-8")
            (root / "manifest.json").symlink_to(private)
            (root / "ui.js").write_text("console.log('ok');", encoding="utf-8")
            (root / "index.html").mkdir()
            with patch("server.ROOT", root):
                ok_headers, ok_body = request("/ui.js")
                link_headers, link_body = request("/manifest.json")
                link_opt_headers, _ = request(
                    "/manifest.json",
                    method="OPTIONS",
                    headers={"Access-Control-Request-Private-Network": "true"},
                )
                dir_headers, _ = request("/index.html")
                missing_headers, _ = request("/plugin.js")
            self.assertIn(b"200 OK", ok_headers)
            self.assertIn(b"Content-type: text/javascript; charset=utf-8", ok_headers)
            self.assertEqual(ok_body, b"console.log('ok');")
            self.assertIn(b"404 Not found", link_headers)
            self.assertNotIn(b"secret", link_body)
            self.assertIn(b"404 Not found", link_opt_headers)
            self.assertNotIn(
                b"Access-Control-Allow-Private-Network: true", link_opt_headers
            )
            self.assertIn(b"404 Not found", dir_headers)
            self.assertIn(b"404 Not found", missing_headers)

    def test_regular_asset_is_served_under_symlinked_root_directory(self):
        with TemporaryDirectory() as directory:
            base = Path(directory)
            real_root = base / "real_plugin"
            real_root.mkdir()
            linked_root = base / "linked_plugin"
            linked_root.symlink_to(real_root, target_is_directory=True)
            (real_root / "manifest.json").write_text('{"ok":true}', encoding="utf-8")
            private = real_root / "private.js"
            private.write_text("secret", encoding="utf-8")
            (real_root / "plugin.js").symlink_to(private)
            with patch("server.ROOT", linked_root):
                ok_headers, ok_body = request("/manifest.json")
                link_headers, link_body = request("/plugin.js")
            self.assertIn(b"200 OK", ok_headers)
            self.assertEqual(ok_body, b'{"ok":true}')
            self.assertIn(b"404 Not found", link_headers)
            self.assertNotIn(b"secret", link_body)

    def test_head_and_preflight(self):
        headers, body = request("/manifest.json", "HEAD")
        self.assertIn(b"200 OK", headers)
        self.assertIn(b"Content-type: application/json; charset=utf-8", headers)
        self.assertIn(b"Access-Control-Allow-Methods: GET, HEAD, OPTIONS", headers)
        self.assertIn(b"X-Content-Type-Options: nosniff", headers)
        self.assertEqual(body, b"")

        headers, body = request("/manifest.json", "OPTIONS")
        self.assertIn(b"204 No Content", headers)
        self.assertIn(b"Access-Control-Allow-Methods: GET, HEAD, OPTIONS", headers)
        self.assertNotIn(b"Access-Control-Allow-Private-Network: true", headers)
        self.assertEqual(body, b"")

        headers, body = request(
            "/manifest.json?v=123",
            "OPTIONS",
            headers={"Access-Control-Request-Private-Network": "true"},
        )
        self.assertIn(b"204 No Content", headers)
        self.assertIn(b"Access-Control-Allow-Methods: GET, HEAD, OPTIONS", headers)
        self.assertIn(b"Access-Control-Allow-Private-Network: true", headers)
        self.assertEqual(body, b"")

    def test_translate_path_aligns_with_assets(self):
        handler = object.__new__(QuietHandler)
        self.assertEqual(
            handler.translate_path("/manifest.json?v=1"),
            str((ROOT / "manifest.json").resolve()),
        )
        for disallowed in ("/", "/README.md", "/../README.md", "/%2e%2e/server.py"):
            with self.subTest(disallowed=disallowed):
                self.assertEqual(handler.translate_path(disallowed), "")

    def test_server_uses_daemon_threads(self):
        self.assertTrue(issubclass(PluginHTTPServer, ThreadingHTTPServer))
        self.assertTrue(PluginHTTPServer.daemon_threads)
        self.assertFalse(PluginHTTPServer.block_on_close)


if __name__ == "__main__":
    unittest.main()
