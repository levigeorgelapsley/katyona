#!/usr/bin/env python3
"""Neon Fret song server: serves the MP3s to the GitHub Pages game, nothing else.

Socket-activated by systemd (user unit, 127.0.0.1:8095), behind Tailscale Funnel at /neonfret.
Only GET/HEAD of /<key>/<song>.mp3 with the right key; CORS only for the game's origins.
Exits after IDLE seconds without requests. Key: ~/neonfret/key (hex, chmod 600).
"""
import hmac
import os
import re
import socket
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.expanduser('~/neonfret')
AUDIO = os.path.join(ROOT, 'audio')
ORIGINS = {'https://levigeorgelapsley.github.io', 'http://localhost:8130', 'http://127.0.0.1:8130'}
IDLE = 600
PATH = re.compile(r'^(?:/neonfret)?/([0-9a-f]{16,64})/([a-z0-9-]{1,64})\.mp3$')
with open(os.path.join(ROOT, 'key')) as f:
    KEY = f.read().strip()
last = time.time()
active = 0
lock = threading.Lock()


class H(BaseHTTPRequestHandler):
    server_version = 'nf'
    sys_version = ''

    def log_message(self, *a):
        pass

    def cors(self):
        o = self.headers.get('Origin', '')
        if o in ORIGINS:
            self.send_header('Access-Control-Allow-Origin', o)
            self.send_header('Vary', 'Origin')
            self.send_header('Access-Control-Expose-Headers', 'Content-Length')

    def fail(self, code):
        self.send_response(code)
        self.cors()
        self.send_header('Content-Length', '0')
        self.end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.cors()
        self.send_header('Access-Control-Allow-Methods', 'GET, HEAD')
        self.send_header('Access-Control-Max-Age', '86400')
        self.end_headers()

    def do_HEAD(self):
        self.serve(False)

    def do_GET(self):
        self.serve(True)

    def serve(self, body):
        global last, active
        with lock:
            active += 1
            last = time.time()
        try:
            m = PATH.match(self.path.split('?')[0])
            if not m or not hmac.compare_digest(m.group(1), KEY):
                return self.fail(404)
            fn = os.path.join(AUDIO, m.group(2) + '.mp3')
            if not os.path.isfile(fn):
                return self.fail(404)
            size = os.path.getsize(fn)
            self.send_response(200)
            self.cors()
            self.send_header('Content-Type', 'audio/mpeg')
            self.send_header('Content-Length', str(size))
            self.send_header('Cache-Control', 'private, max-age=86400')
            self.send_header('X-Robots-Tag', 'noindex')
            self.end_headers()
            if body:
                with open(fn, 'rb') as f:
                    while True:
                        chunk = f.read(256 * 1024)
                        if not chunk:
                            break
                        self.wfile.write(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            with lock:
                active -= 1
                last = time.time()


class Server(ThreadingHTTPServer):
    daemon_threads = True


def main():
    if os.environ.get('LISTEN_FDS') == '1':          # systemd socket activation
        sock = socket.fromfd(3, socket.AF_INET, socket.SOCK_STREAM)
        srv = Server(('127.0.0.1', 0), H, bind_and_activate=False)
        srv.socket = sock
    else:
        port = int(sys.argv[1]) if len(sys.argv) > 1 else 8095
        srv = Server(('127.0.0.1', port), H)

    def idle():
        while True:
            time.sleep(30)
            with lock:
                if active == 0 and time.time() - last > IDLE:
                    os._exit(0)
    threading.Thread(target=idle, daemon=True).start()
    srv.serve_forever()


if __name__ == '__main__':
    main()
