"""Shared bounded HTTP and subprocess transport; no development dispatch."""
import base64
import http.server
from html import escape
from html.parser import HTMLParser
import threading
import collections
import contextlib
import resource
import socket
import sys
import json
import os
import subprocess
import selectors
import time
import publication_runtime as runtime_core
import hosted_application_http as app_http
from fenced_state import FenceError

MAX_REQUEST=app_http.MAX_FRAME
ORIGIN_PROBE=object()

# Server-owned presentation is separate from generated application source.
# Do not buffer whole SSR responses, SSE, downloads or application API data.
BRANDING_HEAD_LIMIT=65536
BRANDING_SCRIPT="<script data-zoebuild-branding>(function(c){var s=document.currentScript;if(s)s.remove();if(c.preview&&window.top!==window.self)return;function mount(){if(!document.body||document.getElementById(c.id))return;var h=document.createElement(\"div\");h.id=c.id;h.style.cssText=\"position:fixed!important;bottom:max(12px,env(safe-area-inset-bottom))!important;right:max(12px,env(safe-area-inset-right))!important;z-index:2147483647!important;display:block!important;max-width:calc(100vw - 24px)!important;\";var r=h.attachShadow({mode:\"closed\"});var style=document.createElement(\"style\");style.textContent=\"a{display:inline-flex;box-sizing:border-box;align-items:center;gap:6px;padding:6px 10px;border:1px solid #80b000;border-radius:8px;background:#c6ff32;color:#142000;text-decoration:none;font:600 12px/18px system-ui,sans-serif;box-shadow:0 2px 10px #0003;white-space:nowrap}a:hover{background:#b7f51d}a:active{background:#a7e900}a:focus-visible{outline:2px solid #142000;outline-offset:2px}img{width:18px;height:18px;object-fit:contain;flex:none}\";var a=document.createElement(\"a\");a.href=c.href;a.target=c.preview?\"_self\":\"_blank\";a.rel=\"noopener noreferrer\";a.setAttribute(\"aria-label\",c.label+(c.preview?\"\":\" (opens in a new tab)\"));a.addEventListener(\"click\",function(e){e.stopPropagation();});var img=document.createElement(\"img\");img.src=c.logo;img.alt=\"\";img.referrerPolicy=\"no-referrer\";img.width=18;img.height=18;var text=document.createElement(\"span\");text.textContent=c.label;a.append(img,text);r.append(style,a);document.body.append(h);}function later(){requestAnimationFrame(function(){requestAnimationFrame(mount);});}if(document.readyState===\"complete\")later();else window.addEventListener(\"load\",later,{once:true});})({\"preview\":false,\"href\":\"https://build.zoeskoul.com\",\"logo\":\"https://build.zoeskoul.com/zoebuild-logo.png\",\"label\":\"Built with ZoeBuild\",\"id\":\"zoebuild-hosted-branding\"});</script>".encode('ascii')

class _BrandingHeadParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=False);self.in_head=False;self.end=None;self.invalid=False;self.html=False;self.meta=[];self.title=False
    def handle_starttag(self,tag,attrs):
        if self.end is not None or self.title:return
        if tag=='html':
            if self.html:self.invalid=True
            self.html=True
        elif tag=='head':
            if self.in_head or not self.html:self.invalid=True
            else:self.in_head=True
        elif self.in_head and tag=='title':self.title=True
        elif self.in_head and tag=='meta':
            names=[v.lower() for k,v in attrs if k in ('name','property') and isinstance(v,str)]
            if any(v in ('og:image','og:image:url','og:image:secure_url','og:image:type','og:image:width','og:image:height','og:image:alt','twitter:image','twitter:image:src','twitter:image:alt','twitter:card') for v in names):
                self.meta.append((self.getpos(),self.get_starttag_text()))
        elif tag=='body' or self.in_head and tag in ('template','svg','math','noscript','textarea','iframe','xmp','plaintext','noembed','noframes'):
            # Do not inject into ambiguous tokenizer/insertion contexts.
            self.invalid=True
    def handle_endtag(self,tag):
        if self.title:
            if tag=='title':self.title=False
            return
        if tag=='head' and self.in_head and not self.invalid and self.end is None:
            self.end=self.getpos();self.in_head=False

class BrandingHead:
    def __init__(self,branding=True,image_url=None):self.pending=b'';self.done=False;self.parser=_BrandingHeadParser();self.parsed=0;self.branding=branding;self.image_url=image_url
    def feed(self,part,final=False):
        if self.done:return part
        data=self.pending+part
        # Latin-1 maps one character to one byte; never decode/re-encode the
        # customer's UTF-8. Limit parsing and retain original streaming bytes.
        prefix=data[:BRANDING_HEAD_LIMIT];p=self.parser
        # Coalesce tiny upstream chunks to avoid repeatedly parsing an
        # incomplete, arbitrarily long HTML token one byte at a time.
        if not final and len(data)<BRANDING_HEAD_LIMIT and len(prefix)-self.parsed<1024 and b'</head>' not in prefix[max(0,self.parsed-6):].lower():
            self.pending=data;return b''
        try:p.feed(prefix[self.parsed:].decode('latin-1'));self.parsed=len(prefix)
        except (ValueError,AssertionError):p.invalid=True
        if p.end is not None and not p.invalid:
            line,col=p.end;lines=prefix.split(b'\n');offset=sum(len(x)+1 for x in lines[:line-1])+col
            if prefix[offset:offset+7].lower()==b'</head>':
                insertion=BRANDING_SCRIPT if self.branding else b''
                head=data[:offset]
                if self.image_url is not None:
                    # Only remove actual parsed metadata tags, never text in
                    # scripts/comments. All offsets use the original bytes.
                    spans=[]
                    for (ml,mc),raw in p.meta:
                        start=sum(len(x)+1 for x in lines[:ml-1])+mc;tag=raw.encode('latin-1')
                        if start>=offset or head[start:start+len(tag)]!=tag:
                            self.done=True;self.pending=b'';return data
                        spans.append((start,start+len(tag)))
                    for start,end in reversed(spans):head=head[:start]+head[end:]
                    url=escape(self.image_url,quote=True)
                    insertion+=f'<meta property="og:image" content="{url}"><meta name="twitter:image" content="{url}"><meta name="twitter:card" content="summary_large_image">'.encode('ascii')
                self.done=True;self.pending=b'';return head+insertion+data[offset:]
        if final or len(data)>=BRANDING_HEAD_LIMIT or p.invalid:
            self.done=True;self.pending=b'';return data
        self.pending=data;return b''

class DomainRedirect:
    """Trusted result from the authenticated production hostname parser only."""
    def __init__(self,location):self.location=location

class Policy:
    """One process-wide admission budget. Only ordinary width is tunable.

    Keep the isolated 512 MiB / 96 PID runtime within the original four
    simultaneous Node relays even when every request targets one project.
    """
    queue = 32
    wait = 8
    relays = 2
    events = 1
    websockets = 2
    inspections = 2
    inspection_window = .05
    upgrade_wait = .2
    header_timeout = 10

    def __init__(self, workers=None):
        if workers is None:
            raw = os.environ.get('ZOEBUILD_GATEWAY_WORKERS', '16')
            if not raw.isascii() or not raw.isdecimal() or len(raw)>2:
                raise ValueError('GATEWAY_WIDTH')
            workers = int(raw)
        if type(workers) is not int or workers not in (4, 8, 16, 32):
            raise ValueError('GATEWAY_WIDTH')
        self.workers = workers
        self.connections = workers + self.queue + self.relays + self.events + self.websockets
        # Include header parsing, file handles, pipes and controller headroom.
        self.validate(resource.getrlimit(resource.RLIMIT_NOFILE)[0],
                      resource.getrlimit(resource.RLIMIT_NPROC)[0],
                      resource.getrlimit(resource.RLIMIT_AS)[0])
        if sys.platform == 'linux':
            # A systemd unit can be more restricted than its user limits.
            from pathlib import Path
            rows = Path('/proc/self/cgroup').read_text().splitlines()
            for row in rows:
                if not row.startswith('0::/'):
                    continue
                group = Path('/sys/fs/cgroup') / row[4:]
                def limit(name):
                    path = group / name
                    raw = path.read_text().strip() if path.is_file() else 'max'
                    return resource.RLIM_INFINITY if raw == 'max' else int(raw)
                self.validate(resource.RLIM_INFINITY,limit('pids.max'),limit('memory.max'))

    def validate(self, descriptors, tasks, memory):
        required = (64 + 2*self.connections + 8*(self.inspections+self.relays+self.events+self.websockets),
                    32 + self.connections*2,
                    (256 + self.connections*12)*1024**2)
        for value, minimum in zip((descriptors, tasks, memory), required):
            if value != resource.RLIM_INFINITY and value < minimum:
                raise ValueError('GATEWAY_RESOURCE_BUDGET')


class QueueTimeout(Exception):
    pass


class Capacity:
    """FIFO handoff. The global socket limit bounds the sum of all waiters."""
    def __init__(self, width, queue_limit=Policy.queue):
        self.queue_limit = queue_limit
        self.available = width
        self.condition = threading.Condition()
        self.waiting = collections.deque()

    @contextlib.contextmanager
    def slot(self, deadline):
        token = object()
        with self.condition:
            if len(self.waiting) >= self.queue_limit:
                deadline = 0
            self.waiting.append(token)
            try:
                while not self.available or self.waiting[0] is not token:
                    left = deadline - time.monotonic()
                    if left <= 0:
                        break
                    self.condition.wait(left)
                acquired = time.monotonic() < deadline and self.available and self.waiting[0] is token
                if acquired:
                    self.available -= 1
            finally:
                self.waiting.remove(token)
                self.condition.notify_all()
        try:
            yield acquired
        finally:
            if acquired:
                with self.condition:
                    self.available += 1
                    self.condition.notify_all()


class Gateway(http.server.ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address, routes, fetch, lookup=None, guard=None, application_http=False, public_domain=None, host_parser=None, stream_fetch=None, websocket_fetch=None, request_host_parser=None, document_branding=None, document_social_image=None, asset_fetch=None, policy=None):
        runtime_core.require(not application_http or (lookup is not None and guard is not None), 'Application HTTP requires current committed authority')
        if public_domain is not None:
            runtime_core.require(application_http and address[0]=='127.0.0.1', 'HTTPS projection requires a private committed gateway')
            app_http.validate_public_domain(public_domain)
        runtime_core.require(public_domain is not None or callable(host_parser), "Explicit host parser required")
        runtime_core.require(stream_fetch is None or (public_domain is not None and application_http), "Streaming requires private production authority")
        runtime_core.require(websocket_fetch is None or stream_fetch is not None, "WebSocket requires private streaming authority")
        self.websocket_fetch=websocket_fetch
        self.policy = policy or Policy()
        self.ordinary = Capacity(self.policy.workers)
        self.relays = Capacity(self.policy.relays,self.policy.queue//2)
        self.events = Capacity(self.policy.events,self.policy.events)
        self.websockets = Capacity(self.policy.websockets,self.policy.websockets)
        self.inspections = Capacity(self.policy.inspections)
        self.process_capacity = Capacity(self.policy.relays + self.policy.websockets)
        self.asset_fetch = asset_fetch
        runtime_core.require(asset_fetch is None or (stream_fetch and callable(asset_fetch)), 'Assets require committed streaming authority')
        self.stream_fetch=stream_fetch
        runtime_core.require(request_host_parser is None or (public_domain is not None and application_http and callable(request_host_parser)), "Authenticated host parser requires private production authority")
        self.request_host_parser=request_host_parser
        runtime_core.require(document_branding is None or (stream_fetch is not None and callable(document_branding)), 'Branding requires committed streaming authority')
        self.document_branding=document_branding
        runtime_core.require(document_social_image is None or (stream_fetch is not None and callable(document_social_image)), "SEO requires committed streaming authority")
        self.document_social_image=document_social_image
        self.host_parser=host_parser
        self.public_domain=public_domain
        self.application_http = application_http
        self.routes = dict(routes)
        self.fetch = fetch
        self.lookup = lookup if lookup is not None else self.routes.get
        self.guard = guard
        self.slots = threading.BoundedSemaphore(self.policy.connections)
        self.request_queue_size = 128
        self.metrics_lock = threading.Lock()
        self.metrics = collections.Counter()
        self.report_at = 0
        super().__init__(address, Handler)

    def metric(self, key, value=1):
        # Fixed keys only. Never log URLs, exceptions, headers or identities.
        with self.metrics_lock:
            self.metrics[key] += value
            now = time.monotonic()
            if now >= self.report_at and self.stream_fetch:
                print('GATEWAY ' + json.dumps(dict(self.metrics)), file=sys.stderr, flush=True)
                self.report_at = now + 30

    def handle_error(self, request, client_address):
        self.metric('transport_error')

    def process_request(self, request, client_address):
        if self.slots.acquire(blocking=False):
            try:
                return super().process_request(request, client_address)
            except (RuntimeError,OSError):
                self.slots.release()
        self.metric('admission_full')
        # This loopback listener must never block behind an overloaded peer.
        try:
            request.settimeout(.05)
            request.sendall(b'HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n'
                            b'Retry-After: 1\r\nCache-Control: no-store\r\nContent-Length: 0\r\n\r\n')
            request.shutdown(socket.SHUT_WR)
            request.setblocking(False)
            request.recv(65536)
        except OSError:
            pass
        finally:
            self.close_request(request)

    def process_request_thread(self, request, client_address):
        start = time.monotonic()
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()
            self.metric('completed')
            elapsed = round((time.monotonic()-start)*1000)
            self.metric('elapsed_ms', elapsed)
            self.metric('latency_le_'+next((str(x) for x in (50,250,1000,5000) if elapsed<=x),'inf'))


class HeaderReader:
    """Limit aggregate header memory before the standard library parses it."""
    def __init__(self, source):
        self.source = source
        self.remaining = 4*app_http.MAX_HEADERS

    def readline(self, size=-1):
        line = self.source.readline(min(size, self.remaining+1) if size >= 0 else self.remaining+1)
        self.remaining -= len(line)
        if self.remaining < 0 or not line:
            raise http.client.HTTPException('Header limit or truncation')
        return line


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.0'
    server_version = 'ZoeBuildGateway'
    sys_version = ''

    def setup(self):
        super().setup()
        self.connection.settimeout(self.server.policy.header_timeout)

    def handle_one_request(self):
        # Socket timeouts alone do not stop trickled headers.
        self.header_timer = threading.Timer(self.server.policy.header_timeout, self.expire_headers)
        self.header_timer.daemon = True
        self.header_timer.start()
        try:
            super().handle_one_request()
        finally:
            self.header_timer.cancel()

    def expire_headers(self):
        with contextlib.suppress(OSError):
            self.connection.shutdown(socket.SHUT_RD)

    def parse_request(self):
        source = self.rfile
        self.rfile = HeaderReader(source)
        try:
            return super().parse_request()
        finally:
            self.rfile = source
            self.header_timer.cancel()

    def send_response(self, code, message=None):
        self.server.metric('status_'+str(code//100)+'xx')
        return super().send_response(code,message)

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

    def overload(self):
        self.server.metric('queue_timeout')
        self.close_connection = True
        self.send_response(503)
        self.send_header('Connection', 'close')
        self.send_header('Content-Length', '0')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Retry-After', '1')
        self.end_headers()

    @contextlib.contextmanager
    def admit(self, pool):
        start = time.monotonic()
        with pool.slot(self.queue_deadline) as ok:
            self.server.metric('queue_ms', round((time.monotonic()-start)*1000))
            if not ok:
                self.overload()
            yield ok

    def forward(self, method):
        self.queue_deadline = time.monotonic() + self.server.policy.wait
        # Do not tie up an ordinary slot while waiting for a long-lived relay.
        if self.server.stream_fetch is not None:
            return self.dispatch(method)
        with self.admit(self.server.ordinary) as ok:
            if ok:
                self.dispatch(method)

    def dispatch(self, method):
        try:
            values=self.headers.get_all('Host', [])
            domain=self.server.public_domain;public_origin=None
            runtime_core.require(runtime_core.safe_path(self.path) and self.requestline.split()[1] == self.path, 'Invalid request target')
            if domain is None:host=self.server.host_parser(values,self.server.server_port)
            else:
                runtime_core.require(len(values)==1,'Exactly one Host required')
                if self.server.request_host_parser is not None:
                    parsed=self.server.request_host_parser(values,self.headers,method,self.path)
                    if parsed is None:self.send_error(404);return
                    if parsed is ORIGIN_PROBE:
                        self.send_response(204);self.send_header('Cache-Control','private, no-store');self.end_headers();return
                    if isinstance(parsed,DomainRedirect):
                        runtime_core.require(method in ('GET','HEAD') and app_http.value_ok(parsed.location) and parsed.location.startswith('https://'),'Invalid domain redirect')
                        self.send_response(307);self.send_header('Location',parsed.location);self.send_header('Cache-Control','private, no-store');self.send_header('Referrer-Policy','no-referrer');self.send_header('Content-Length','0');self.end_headers();return
                else:parsed=self.server.host_parser(values,self.server.server_port) if self.server.host_parser else app_http.canonical_host(values[0],domain)
                if isinstance(parsed,tuple):
                    runtime_core.require(len(parsed)==2 and isinstance(parsed[0],str) and (parsed[1] is None or isinstance(parsed[1],str)),'Invalid application host resolution');host,public_origin=parsed
                else:host,public_origin=parsed,None
            if self.server.websocket_fetch is not None and self.headers.get_all('Upgrade'):
                frame=app_http.websocket_request(method,self.path,host,self.headers,domain,public_origin)
                self.queue_deadline = time.monotonic() + self.server.policy.upgrade_wait
                with self.admit(self.server.websockets) as ok:
                    if not ok:return
                    with self.admit(self.server.process_capacity) as ready:
                        if ready:return self.forward_websocket(host,frame)
                        return
            if self.server.stream_fetch is not None:
                frame=app_http.stream_request(method,self.path,host,self.headers,domain,public_origin)
                return self.forward_stream(host,method,frame)
            if self.server.application_http:
                frame = app_http.from_http(method, self.path, host, self.headers, self.rfile, domain,public_origin)
            else:
                runtime_core.require(not self.headers.get_all('Transfer-Encoding') and self.headers.get_all('Content-Length', []) in ([], ['0']), 'Request body unsupported')
        except QueueTimeout:
            self.overload()
            return
        except app_http.BodyLimit:
            self.send_error(413)
            return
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

    def forward_websocket(self,host,frame):
        self.close_connection=True
        if self.request_version!='HTTP/1.1':self.send_error(505);return
        channel=None;started=False
        try:
            project=self.server.lookup(host)
            before=self.server.guard(host,project) if project is not None else None
            if not isinstance(before,tuple) or before[0]!='fenced':self.send_error(404);return
            def check():
                if self.server.lookup(host)!=project or self.server.guard(host,project)!=before:raise PermissionError('APPLICATION_WEBSOCKET_REVOKED')
            check();channel=self.server.websocket_fetch(host,project,frame,before)
            if channel is None:self.send_error(404);return
            check();channel.send(frame);status,headers=app_http.websocket_response(channel.receive(),frame);check()
            if status!=101:self.send_error(status);return
            self.protocol_version='HTTP/1.1';started=True
            self.send_response(101);self.send_header('Upgrade','websocket');self.send_header('Connection','Upgrade')
            for k,v in headers:self.send_header(k,v)
            self.end_headers();self.wfile.flush()
            self.connection.setblocking(False)
            try:
                # Drain bytes already buffered by the HTTP parser before raw
                # socket mode. A nonblocking empty peek is not an EOF proof.
                initial=self.rfile.peek(1);initial=self.rfile.read(len(initial)) if initial else b''
            except (BlockingIOError,OSError):initial=b''
            channel.tunnel(self.connection,initial,check)
        except Exception as e:
            self.server.metric('websocket_failure')
            if not started:self.send_error(404 if isinstance(e,PermissionError) else 502)
        finally:
            if channel is not None:channel.close()

    def forward_stream(self,host,method,frame):
        # Do not read unadmitted uploads or open a subprocess before a current
        # committed grant. Recheck the exact binding at every byte boundary.
        self.close_connection=True
        if self.request_version!='HTTP/1.1':self.send_error(505);return
        try:
            project=self.server.lookup(host)
            before=self.server.guard(host,project) if project is not None else None
        except Exception:self.send_error(503);return
        if not isinstance(before,tuple) or before[0]!='fenced':self.send_error(404);return
        deadline=time.monotonic()+app_http.STREAM_SECONDS
        def check():
            if time.monotonic()>=deadline:raise TimeoutError('APPLICATION_STREAM_DEADLINE')
            if self.server.lookup(host)!=project or self.server.guard(host,project)!=before:raise PermissionError('APPLICATION_STREAM_REVOKED')
        with contextlib.ExitStack() as stack:
            if self.server.asset_fetch and method in ('GET','HEAD') and frame['path'].startswith(('/assets/','/media/')):
                try:
                    with self.admit(self.server.ordinary) as ok:
                        if not ok:return
                        asset=self.server.asset_fetch(host,project,frame,before)
                        if asset is not None:
                            with asset as opened:
                                check()
                                if not opened.authorized(self.server.inspections,self.queue_deadline):
                                    self.send_error(404);return
                                check()
                                self.server.metric('asset')
                                return opened.send(self,method,dict(frame['headers']),check)
                except QueueTimeout:
                    self.overload()
                    return
                except PermissionError:
                    if not self.asset_started:self.send_error(404)
                    return
                except Exception as exc:
                    self.server.metric('asset_failure')
                    # Fixed, bounded keys only: no paths or raw exception text.
                    if isinstance(exc,FenceError) and len(exc.args)==1 and exc.args[0] in (
                        'HOSTING_RETAINED_ARTIFACT_DIGEST','HOSTING_RETAINED_ARTIFACT_ICU_UNAVAILABLE',
                        'HOSTING_RETAINED_ARTIFACT_ORDER_PATH','HOSTING_RETAINED_ARTIFACT_ORDER_KEY',
                        'HOSTING_RETAINED_ARTIFACT_ORDER_AMBIGUOUS','HOSTING_ASSET_DIGEST',
                        'HOSTING_ASSET_FILE','HOSTING_ASSET_CHANGED'):
                        self.server.metric('asset_failure_'+exc.args[0])
                    if not self.asset_started:self.send_error(502)
                    return
            pool=self.server.events if 'text/event-stream' in dict(frame['headers']).get('accept','').lower() else self.server.relays
            if not stack.enter_context(self.admit(pool)):return
            if not stack.enter_context(self.admit(self.server.process_capacity)):return
            self.server.metric('relay')
            return self.relay_stream(host,project,method,frame,before,check)

    asset_started=False

    def relay_stream(self,host,project,method,frame,before,check):
        channel=None;started=False
        try:
            check();branding=bool(self.server.document_branding and self.server.document_branding(host,project,before))
            image_path=self.server.document_social_image(host,project,before) if self.server.document_social_image and method in ('GET','HEAD') and frame['path'].split('?',1)[0]=='/' else None
            image_url=frame['origin']+image_path if image_path is not None else None
            if (branding or image_url) and method in ('GET','HEAD'):
                # A cached unbranded document cannot bypass a renewed policy.
                request_headers=dict(frame['headers'])
                if image_url or 'text/html' in request_headers.get('accept','').lower() or request_headers.get('sec-fetch-dest')=='document':
                    frame={**frame,'headers':[[k,v] for k,v in frame['headers'] if k not in ('if-none-match','if-modified-since')]}
            check();channel=self.server.stream_fetch(host,project,frame,before)
            if channel is None:self.send_error(404);return
            check();channel.send(frame)
            for part in app_http.stream_body(self.rfile,frame['length'],check):channel.send(base64.b64encode(part).decode('ascii'))
            check();channel.send(None)
            status,mime,location,headers=app_http.stream_response(channel.receive(),self.server.public_domain)
            transformer=BrandingHead(branding,image_url) if (branding or image_url) and method=='GET' and status==200 and mime.split(';',1)[0].strip().lower()=='text/html' and not any(k=='content-disposition' for k,_ in headers) else None
            if transformer is not None:headers=[[k,v] for k,v in headers if k not in ('etag','last-modified','accept-ranges','content-range')]
            check();self.protocol_version='HTTP/1.1';started=True
            self.send_response(status);self.send_header('Content-Type',mime);self.send_header('Cache-Control','no-store')
            self.send_header('X-Content-Type-Options','nosniff');self.send_header('Referrer-Policy','no-referrer');self.send_header('Connection','close')
            if location:self.send_header('Location',location)
            for k,v in headers:self.send_header(k,v)
            no_body=method=='HEAD' or status in (204,205,304)
            if not no_body:self.send_header('Transfer-Encoding','chunked')
            elif status==205:self.send_header('Content-Length','0')
            self.end_headers();total=0
            while True:
                check();raw=channel.receive();check();value=json.loads(raw)
                if value is None:break
                part=app_http.decode_bytes(value,app_http.STREAM_CHUNK);total+=len(part)
                if no_body or not part or total>app_http.STREAM_RESPONSE:raise ValueError('APPLICATION_STREAM_RESPONSE_LIMIT')
                if transformer is not None:part=transformer.feed(part)
                if part:self.wfile.write(('%x\r\n'%len(part)).encode()+part+b'\r\n');self.wfile.flush()
            check()
            if transformer is not None:
                part=transformer.feed(b'',final=True);check()
                if part:self.wfile.write(('%x\r\n'%len(part)).encode()+part+b'\r\n');self.wfile.flush()
            if not no_body:self.wfile.write(b'0\r\n\r\n');self.wfile.flush()
        except Exception as e:
            self.server.metric('upstream_failure')
            # After response headers, abort without a terminal chunk: never
            # turn a revoked or truncated response into a successful response.
            if not started:self.send_error(413 if isinstance(e,app_http.BodyLimit) else 404 if isinstance(e,PermissionError) else 400 if isinstance(e,ValueError) and channel is None else 502)
        finally:
            if channel is not None:channel.close()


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


class StreamProcess(LineProcess):
    """Bounded one-request line frames over the same isolated exec transport."""
    def __init__(self,argv):
        super().__init__(argv,app_http.STREAM_LINE,app_http.STREAM_IDLE)
        self.deadline=time.monotonic()+app_http.STREAM_SECONDS;self.pending=bytearray()
    def wait(self,fd,event):
        with selectors.DefaultSelector() as sel:
            sel.register(fd,event);left=min(self.timeout,self.deadline-time.monotonic())
            if left<=0 or not sel.select(left):raise TimeoutError('STREAM_IPC_DEADLINE')
    def send(self,value):
        raw=json.dumps(value,separators=(',',':'),allow_nan=False).encode()+b'\n'
        if len(raw)>self.limit:raise ValueError('STREAM_IPC_LIMIT')
        fd=self.p.stdin.fileno();view=memoryview(raw)
        while view:
            self.wait(fd,selectors.EVENT_WRITE)
            try:n=os.write(fd,view)
            except BlockingIOError:continue
            if n<=0:raise RuntimeError('STREAM_IPC_WRITE')
            view=view[n:]
    def receive(self):
        fd=self.p.stdout.fileno()
        while True:
            end=self.pending.find(b'\n')
            if end>=0:
                if end>self.limit:raise RuntimeError('STREAM_IPC_LIMIT')
                raw=bytes(self.pending[:end]);del self.pending[:end+1];return raw
            if len(self.pending)>self.limit:raise RuntimeError('STREAM_IPC_LIMIT')
            self.wait(fd,selectors.EVENT_READ)
            try:part=os.read(fd,65536)
            except BlockingIOError:continue
            if not part:raise RuntimeError('STREAM_IPC_EOF')
            self.pending.extend(part)


class WebSocketProcess(StreamProcess):
    """Bounded duplex transport; no protocol upgrade until validated metadata.
    The grant is rechecked even on idle sockets. No replay or redirection."""
    def tunnel(self,sock,initial,check):
        cap=app_http.STREAM_CHUNK*2;incoming=bytearray(initial);outgoing=bytearray(self.pending);self.pending.clear()
        if len(incoming)>cap or len(outgoing)>cap:raise ValueError('WEBSOCKET_BUFFER_LIMIT')
        counts=[len(incoming),len(outgoing)];deadline=time.monotonic()+app_http.WS_SECONDS;idle=time.monotonic()+app_http.WS_IDLE
        child_in=self.p.stdin.fileno();child_out=self.p.stdout.fileno();eof=False
        while True:
            check();now=time.monotonic()
            if now>=deadline or now>=idle:raise TimeoutError('WEBSOCKET_DEADLINE')
            if eof and not outgoing:return
            with selectors.DefaultSelector() as sel:
                events=(selectors.EVENT_READ if not eof and len(incoming)<cap else 0)|(selectors.EVENT_WRITE if outgoing else 0)
                if events:sel.register(sock,events,'socket')
                if incoming and not eof:sel.register(child_in,selectors.EVENT_WRITE,'in')
                if not eof and len(outgoing)<cap:sel.register(child_out,selectors.EVENT_READ,'out')
                ready=sel.select(min(1,deadline-now,idle-now))
            for key,events in ready:
                check()
                try:
                    if key.data=='socket':
                        if events&selectors.EVENT_READ:
                            part=sock.recv(min(app_http.STREAM_CHUNK,cap-len(incoming)))
                            if not part:return
                            incoming.extend(part);counts[0]+=len(part);idle=time.monotonic()+app_http.WS_IDLE
                        if events&selectors.EVENT_WRITE and outgoing:
                            n=sock.send(outgoing)
                            if n<=0:return
                            del outgoing[:n];idle=time.monotonic()+app_http.WS_IDLE
                    elif key.data=='in':
                        if not incoming or eof:continue
                        n=os.write(child_in,incoming)
                        if n<=0:return
                        del incoming[:n];idle=time.monotonic()+app_http.WS_IDLE
                    else:
                        part=os.read(child_out,min(app_http.STREAM_CHUNK,cap-len(outgoing)))
                        if not part:eof=True;incoming.clear()
                        else:outgoing.extend(part);counts[1]+=len(part);idle=time.monotonic()+app_http.WS_IDLE
                except BlockingIOError:continue
                if max(counts)>app_http.WS_BYTES:raise ValueError('WEBSOCKET_BYTE_LIMIT')
