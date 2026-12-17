"""Local-only development fixtures. Never packaged or dispatched by production."""
import http.server
import os
from pathlib import Path
import threading
import publication_runtime as runtime

if runtime.ROOT is None:
    runtime.ROOT = Path.home() / ".zoeskoul" / "publish-pilot"

PORT=33105


def deploy(args):
    raise RuntimeError("BUILD_STANDALONE_HOSTING_NOT_READY")


def load_deployment(digest):
    raise RuntimeError("BUILD_STANDALONE_HOSTING_NOT_READY")


def dev_host():
    runtime.require(os.uname().nodename=="jean-VirtualBox" and os.environ.get("USER")=="jean", "Private pilot is restricted to the verified development VM")
    os.umask(0o077)
    runtime.require(not runtime.ROOT.is_symlink() and not runtime.ROOT.parent.is_symlink(), "Unsafe pilot root")
    runtime.ROOT.mkdir(parents=True,exist_ok=True,mode=0o700)
    runtime.require(runtime.ROOT.stat().st_uid==os.getuid() and runtime.ROOT.stat().st_mode&0o077==0,"Pilot root permissions")

def serve_gateway(resolve,allow_unpublished=False):
    # Each request resolves a verified deployment; a stable gateway can switch
    # an atomic activation pointer without restarting or changing the port.
    # A managed gateway must restart even when deliberately unpublished.
    receipt=None if allow_unpublished else resolve()[2]
    slots=threading.BoundedSemaphore(4)
    class Handler(http.server.BaseHTTPRequestHandler):
        protocol_version="HTTP/1.0"
        def setup(self):
            super().setup();self.connection.settimeout(15)
        def log_message(self,*_):pass
        def do_GET(self):self.forward("GET")
        def do_HEAD(self):self.forward("HEAD")
        def forward(self,method):
            if self.headers.get("Host")!=f"127.0.0.1:{PORT}" or not runtime.safe_path(self.path):
                self.send_error(400);return
            if not slots.acquire(blocking=False):self.send_error(503);return
            try:
                selected=resolve()
                if selected is None and allow_unpublished:
                    self.send_error(404,"Private site unpublished");return
                d,name,_=selected
                status,mime,location,data=runtime.fetch(d,name,self.path,method)
            except Exception:
                self.send_error(502);return
            finally:slots.release()
            self.send_response(status);self.send_header("Content-Type",mime)
            self.send_header("Cache-Control","no-store");self.send_header("X-Content-Type-Options","nosniff")
            self.send_header("Referrer-Policy","no-referrer")
            if location:self.send_header("Location",location)
            self.send_header("Content-Length",str(len(data)));self.end_headers()
            if method=="GET":self.wfile.write(data)
    with http.server.ThreadingHTTPServer(("127.0.0.1",PORT),Handler) as server:
        print(f"PRIVATE_GATEWAY_READY=http://127.0.0.1:{PORT}/; OBJECT_SHA256={receipt['objectSha256'] if receipt else 'managed'}",flush=True)
        server.serve_forever()
