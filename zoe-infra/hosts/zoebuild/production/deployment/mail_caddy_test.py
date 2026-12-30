"""Exercise Caddy's real handler ordering on loopback, including the first-tenant fallback."""
import http.client
import os
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import mail_first
import mail_release


class Workspace(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200 if self.headers.get('X-ZoeMail-Route') == mail_first.KEY else 403)
        self.end_headers()

    def log_message(self, *args):
        pass


class Entry(unittest.TestCase):
    def test_entry(self):
        tenant = dict(business=mail_first.BUSINESS, sites=[], suspended=False)
        first, _ = mail_first.rewrite_site(b'mail.zoeskoul.com {\n    tls /fixture/crt /fixture/key\n}\n', tenant)
        with HTTPServer(('127.0.0.1', 0), Workspace) as upstream:
            threading.Thread(target=upstream.serve_forever, daemon=True).start()
            try:
                for name, site in [('generic', mail_release.ingress([tenant])[0]),
                                   ('first', first.decode().replace('    tls /fixture/crt /fixture/key',''))]:
                    with self.subTest(name=name), tempfile.TemporaryDirectory() as root:
                        self.exercise(site, root, upstream.server_port, name == 'first')
            finally:
                upstream.shutdown()

    def exercise(self, site, root, upstream, first):
        binary = os.environ.get('ZOEMAIL_CADDY') or shutil.which('caddy')
        self.assertTrue(binary, 'Set ZOEMAIL_CADDY to the reviewed Caddy binary')
        key, host = mail_first.KEY, mail_release.MAIL
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = sock.getsockname()[1]
        site = site.replace(host+' {', f'http://{host}:{port} {{\n    bind 127.0.0.1', 1)
        site = site.replace(f'zoemail-{key}:3006', f'127.0.0.1:{upstream}')
        path = Path(root)/'Caddyfile'
        path.write_text('{\n    admin off\n    auto_https off\n    persist_config off\n}\n'+site)
        proc = subprocess.Popen([binary, 'run', '--config', str(path)], cwd=root,
                                env={'HOME': root}, stderr=subprocess.PIPE)
        def get(path, cookie=''):
            conn = http.client.HTTPConnection('127.0.0.1', port, timeout=3)
            try:
                conn.request('GET', path, headers={'Host': host, 'Cookie': cookie})
                res = conn.getresponse()
                res.read()
                return res
            finally:
                conn.close()
        try:
            for _ in range(100):
                if proc.poll() is not None:
                    self.fail(proc.stderr.read().decode()[-1000:])
                try:
                    root_response = get('/')
                    break
                except ConnectionRefusedError:
                    time.sleep(.05)
            else:
                self.fail('Caddy did not start')
            entry = '/t/'+key
            self.assertEqual(root_response.status, 303 if first else 404)
            if first:
                self.assertEqual(root_response.getheader('Location'), entry)
            response = get(entry)
            cookie = '__Host-zoemail-route='+key
            self.assertEqual(response.getheader('Set-Cookie'), cookie+'; Path=/; Secure; HttpOnly; SameSite=Lax')
            self.assertEqual(response.getheader('Cache-Control'), 'no-store')
            self.assertEqual(response.status, 303)
            self.assertEqual(response.getheader('Location'), '/')
            self.assertEqual(get('/', cookie).status, 200)
            self.assertEqual(get('/api/application', cookie).status, 404)
            self.assertEqual(get('/t/unknown', cookie).status, 404)
        finally:
            if proc.poll() is None:
                proc.terminate()
            proc.communicate(timeout=5)
