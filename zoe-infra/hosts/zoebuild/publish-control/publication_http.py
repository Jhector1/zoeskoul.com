"""Shared bounded HTTP and subprocess transport; no development dispatch."""
import http.server
import threading
import json
import os
import subprocess
import selectors
import time
import publication_runtime as runtime_core
import hosted_application_http as app_http

MAX_WORKERS=4
MAX_REQUEST=app_http.MAX_FRAME

class Gateway(http.server.ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address, routes, fetch, lookup=None, guard=None, application_http=False, public_domain=None, host_parser=None):
        runtime_core.require(not application_http or (lookup is not None and guard is not None), 'Application HTTP requires current committed authority')
        if public_domain is not None:
            runtime_core.require(application_http and address[0]=='127.0.0.1', 'HTTPS projection requires a private committed gateway')
            app_http.validate_public_domain(public_domain)
        runtime_core.require(public_domain is not None or callable(host_parser), "Explicit host parser required")
        self.host_parser=host_parser
        self.public_domain=public_domain
        self.application_http = application_http
        self.routes = dict(routes)
        self.fetch = fetch
        self.lookup = lookup if lookup is not None else self.routes.get
        self.guard = guard
        self.slots = threading.BoundedSemaphore(MAX_WORKERS)
        super().__init__(address, Handler)

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()

class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.0'
    server_version = 'ZoeBuildGateway'
    sys_version = ''

    def setup(self):
        super().setup()
        self.connection.settimeout(10)

    def log_message(self, *_):
        pass

    def do_GET(self):
        self.forward('GET')

    def do_HEAD(self):
        self.forward('HEAD')

    def do_POST(self):
        self.application_method('POST')

    def do_PUT(self): self.application_method('PUT')
    def do_PATCH(self): self.application_method('PATCH')
    def do_DELETE(self): self.application_method('DELETE')
    def do_OPTIONS(self): self.application_method('OPTIONS')
    def do_CONNECT(self): self.send_error(405)
    def do_TRACE(self): self.send_error(405)

    def application_method(self, method):
        if not self.server.application_http: self.send_error(405)
        else: self.forward(method)

    def forward(self, method):
        try:
            values=self.headers.get_all('Host', [])
            domain=self.server.public_domain
            if domain is None:host=self.server.host_parser(values,self.server.server_port)
            else:
                runtime_core.require(len(values)==1,'Exactly one Host required')
                host=app_http.canonical_host(values[0],domain)
            runtime_core.require(runtime_core.safe_path(self.path) and self.requestline.split()[1] == self.path, 'Invalid request target')
            if self.server.application_http:
                frame = app_http.from_http(method, self.path, host, self.headers, self.rfile, domain)
            else:
                runtime_core.require(not self.headers.get_all('Transfer-Encoding') and self.headers.get_all('Content-Length', []) in ([], ['0']), 'Request body unsupported')
        except (ValueError, IndexError, OSError):
            self.send_error(400)
            return
        try:
            project = self.server.lookup(host)
        except Exception:
            self.send_error(503)
            return
        if project is None:
            self.send_error(404)
            return
        try:
            before = self.server.guard(host, project) if self.server.guard else (project,)
            if before is None:
                self.send_error(404)
                return
            if self.server.application_http:
                if not isinstance(before, tuple) or before[0] != 'fenced':
                    self.send_error(404)
                    return
                result = self.server.fetch(host, project, method, self.path, frame)
                if result is not None: result = app_http.decode_response(app_http.encode_response(result,self.server.public_domain),self.server.public_domain)
            else:
                result = self.server.fetch(host, project, method, self.path)
        except Exception:
            self.send_error(502)
            return
        # Recheck after a potentially slow runtime fetch. A removed route or
        # expired lease must not deliver an old response from an in-flight worker.
        try:
            still_authorized = self.server.lookup(host) == project and (not self.server.guard or self.server.guard(host, project) == before)
        except Exception:
            self.send_error(503)
            return
        if not still_authorized or result is None:
            self.send_error(404)
            return
        if self.server.application_http:
            status, mime, location, body, response_headers = result
        else:
            status, mime, location, body = result
            response_headers = []
        self.send_response(status)
        self.send_header('Content-Type', mime)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'no-referrer')
        if location:
            self.send_header('Location', location)
        for key, value in response_headers:
            self.send_header(key, value)
        if method != 'HEAD' and status not in (204, 304, 205):
            self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        if method != 'HEAD' and status not in (204, 304, 205):
            self.wfile.write(body)

class LineProcess:
    """One request at a time, bounded IPC in both directions; no implicit retry."""
    def __init__(self, argv, limit, timeout):
        self.limit, self.timeout = limit, timeout
        self.p = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.DEVNULL, bufsize=0)
        os.set_blocking(self.p.stdin.fileno(), False)
        os.set_blocking(self.p.stdout.fileno(), False)
    def exchange(self, value):
        raw = json.dumps(value, separators=(',', ':'), allow_nan=False).encode()+b'\n'
        if len(raw)>MAX_REQUEST or self.p.poll() is not None: raise RuntimeError('IPC_REQUEST_DENIED')
        deadline=time.monotonic()+self.timeout
        def wait(fd, events):
            with selectors.DefaultSelector() as sel:
                sel.register(fd,events)
                left=deadline-time.monotonic()
                if left<=0 or not sel.select(left): raise TimeoutError('IPC_DEADLINE')
        fd=self.p.stdin.fileno(); view=memoryview(raw)
        while view:
            wait(fd,selectors.EVENT_WRITE)
            try: count=os.write(fd,view)
            except BlockingIOError: continue
            if count<=0: raise RuntimeError('IPC_WRITE_FAILED')
            view=view[count:]
        chunks=bytearray(); fd=self.p.stdout.fileno()
        while True:
            wait(fd,selectors.EVENT_READ)
            try: part=os.read(fd,65536)
            except BlockingIOError: continue
            if not part: raise RuntimeError('IPC_EOF')
            chunks.extend(part)
            if len(chunks)>self.limit: raise RuntimeError('IPC_LIMIT')
            if b'\n' in part:
                if chunks.find(b'\n')!=len(chunks)-1: raise RuntimeError('IPC_EXTRA_DATA')
                return bytes(chunks[:-1])
    def close(self):
        self.p.stdin.close()
        try: self.p.wait(timeout=1)
        except subprocess.TimeoutExpired:
            self.p.terminate()
            try: self.p.wait(timeout=1)
            except subprocess.TimeoutExpired: self.p.kill();self.p.wait(timeout=2)
        finally: self.p.stdout.close()
