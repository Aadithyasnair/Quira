"""
server.py — Quira local HTTP server
Serves the static Quira app from this directory.
Uses only Python stdlib — no pip packages needed.
"""
import http.server
import socketserver
import webbrowser
import threading
import os
import sys
import signal

# ── Configuration ──────────────────────────────────────────────
PORT      = 8765
HOST      = "127.0.0.1"
BASE_DIR  = os.path.dirname(os.path.abspath(__file__))

# ── MIME types (extended) ──────────────────────────────────────
EXTRA_TYPES = {
    ".js":    "application/javascript",
    ".mjs":   "application/javascript",
    ".css":   "text/css",
    ".html":  "text/html",
    ".json":  "application/json",
    ".svg":   "image/svg+xml",
    ".ico":   "image/x-icon",
    ".png":   "image/png",
    ".webp":  "image/webp",
    ".woff2": "font/woff2",
    ".woff":  "font/woff",
    ".ttf":   "font/ttf",
    ".pdf":   "application/pdf",
}


class QuiraHandler(http.server.SimpleHTTPRequestHandler):
    """Static file handler with CORS for Ollama and MIME fixes."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=BASE_DIR, **kwargs)

    def guess_type(self, path):
        ext = os.path.splitext(str(path))[1].lower()
        if ext in EXTRA_TYPES:
            return EXTRA_TYPES[ext]
        return super().guess_type(path)

    def end_headers(self):
        # CORS — allow the page to call Ollama on localhost:11434
        self.send_header("Access-Control-Allow-Origin",  "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        # Cache control — serve fresh during dev
        self.send_header("Cache-Control", "no-cache, no-store, must-revalidate")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(200)
        self.end_headers()

    def log_message(self, fmt, *args):
        # If this is an error report (code 404, message File not found)
        if "code" in fmt:
            req = getattr(self, "requestline", "")
            skip = (".js", ".css", ".png", ".ico", ".svg", ".woff")
            if any(s in req for s in skip):
                return
            print(f"  → Error: {fmt % args} (for request: '{req}')")
            return

        # Normal request logging
        path = args[0] if args else ""
        skip = (".js", ".css", ".png", ".ico", ".svg", ".woff")
        if any(s in str(path) for s in skip):
            return
        print(f"  → {fmt % args}")


def open_browser(url: str):
    """Open the browser after a short delay so the server starts first."""
    def _open():
        import time
        time.sleep(0.8)
        webbrowser.open(url)
    threading.Thread(target=_open, daemon=True).start()


def main():
    url = f"http://{HOST}:{PORT}"

    print()
    print("  ╔══════════════════════════════════════╗")
    print("  ║            Quira  Server             ║")
    print("  ╚══════════════════════════════════════╝")
    print(f"  ✓ Serving from : {BASE_DIR}")
    print(f"  ✓ URL          : {url}")
    print(f"  ✓ Ollama proxy : http://localhost:11434")
    print()
    print("  Opening browser…  (Press Ctrl+C to stop)")
    print()

    # Allow socket re-use so restart is instant
    socketserver.TCPServer.allow_reuse_address = True

    try:
        with socketserver.TCPServer((HOST, PORT), QuiraHandler) as httpd:
            # Graceful shutdown on Ctrl+C
            signal.signal(signal.SIGINT, lambda *_: (print("\n  Stopped."), httpd.shutdown()))
            open_browser(url)
            httpd.serve_forever()
    except OSError as e:
        if "address already in use" in str(e).lower() or e.errno == 10048:
            print(f"  ⚠  Port {PORT} is already in use.")
            print(f"     Quira may already be running — opening browser anyway.")
            open_browser(url)
            input("  Press Enter to exit…")
        else:
            raise


if __name__ == "__main__":
    main()
