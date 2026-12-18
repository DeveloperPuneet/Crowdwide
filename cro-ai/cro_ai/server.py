"""A tiny HTTP endpoint: GET /health for hosting platforms, POST /wake so the website can nudge a sleeping service.

Free hosting tiers put idle web services to sleep. The website sends a wake request when someone pings @cro;
that HTTP request starts the service, and the worker then finds the job in the database queue.
"""
from __future__ import annotations

import hmac
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def make_server(port: int, token: str, wake: threading.Event, status) -> ThreadingHTTPServer:
    class Handler(BaseHTTPRequestHandler):
        def _send(self, code: int, payload: dict) -> None:
            body = json.dumps(payload).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):  # noqa: N802
            if self.path.split("?")[0] in {"/", "/health"}:
                self._send(200, {"ok": True, "service": "cro-ai", **status()})
            else:
                self._send(404, {"ok": False})

        def do_POST(self):  # noqa: N802
            if self.path.split("?")[0] != "/wake":
                return self._send(404, {"ok": False})
            sent = self.headers.get("X-Cro-Token", "")
            if not token or not hmac.compare_digest(sent.encode(), token.encode()):
                return self._send(401, {"ok": False})
            wake.set()
            self._send(202, {"ok": True})

        def log_message(self, *args):  # keep the logs for real events
            return

    return ThreadingHTTPServer(("0.0.0.0", port), Handler)
