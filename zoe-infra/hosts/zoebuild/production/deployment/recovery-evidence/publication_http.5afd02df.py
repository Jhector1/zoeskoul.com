"""Shared bounded HTTP and subprocess transport; no development dispatch."""
import base64
import http.server
from html import escape
from html.parser import HTMLParser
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
ORIGIN_PROBE=object()

# Server-owned presentation is separate from generated application source.
# Do not buffer whole SSR responses, SSE, downloads or application API data.
BRANDING_HEAD_LIMIT=65536
BRANDING_SCRIPT='<script data-zoebuild-branding>(function(){var s=document.currentScript;if(s)s.remove();function mount(){if(!document.body||document.getElementById("zoebuild-hosted-branding"))return;var h=document.createElement("div");h.id="zoebuild-hosted-branding";h.style.cssText="position:fixed!important;bottom:12px!important;right:12px!important;z-index:2147483647!important;display:block!important;";var r=h.attachShadow({mode:"closed"});var a=document.createElement("a");a.href="https://build.zoeskoul.com";a.target="_blank";a.rel="noopener noreferrer";a.setAttribute("aria-label","Built with ZoeBuild (opens in a new tab)");a.style.cssText="display:inline-flex;align-items:center;gap:7px;padding:8px 12px;border:1px solid #404040;border-radius:7px;background:#171717;color:#fff;text-decoration:none;font:500 13px system-ui,sans-serif;box-shadow:0 2px 8px #0003;white-space:nowrap";var mark=document.createElement("span");mark.textContent="ZoeBuild";mark.style.cssText="font-weight:650;color:#fff";a.append(document.createTextNode("Built with "),mark);r.append(a);document.body.append(h);}function later(){requestAnimationFrame(function(){requestAnimationFrame(mount);});}if(document.readyState==="complete")later();else window.addEventListener("load",later,{once:true});})();</script>'.encode('ascii')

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

class Gateway(http.server.ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address, routes, fetch, lookup=None, guard=None, application_http=False, public_domain=None, host_parser=None, stream_fetch=None, websocket_fetch=None, request_host_parser=None, document_branding=None, document_social_image=None):
        runtime_core.require(not application_http or (lookup is not None and guard is not None), 'Application HTTP requires current committed authority')
        if public_domain is not None:
            runtime_core.require(application_http and address[0]=='127.0.0.1', 'HTTPS projection requires a private committed gateway')
            app_http.validate_public_domain(public_domain)
        runtime_core.require(public_domain is not None or callable(host_parser), "Explicit host parser required")
        runtime_core.require(stream_fetch is None or (public_domain is not None and application_http), "Streaming requires private production authority")
        runtime_core.require(websocket_fetch is None or stream_fetch is not None, "WebSocket requires private streaming authority")
        self.websocket_fetch=websocket_fetch
        self.websocket_slots=threading.BoundedSemaphore(2)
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
                return self.forward_websocket(host,frame)
            if self.server.stream_fetch is not None:
                frame=app_http.stream_request(method,self.path,host,self.headers,domain,public_origin)
                return self.forward_stream(host,method,frame)
            if self.server.application_http:
                frame = app_http.from_http(method, self.path, host, self.headers, self.rfile, domain,public_origin)
            else:
                runtime_core.require(not self.headers.get_all('Transfer-Encoding') and self.headers.get_all('Content-Length', []) in ([], ['0']), 'Request body unsupported')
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
        if not self.server.websocket_slots.acquire(blocking=False):self.send_error(503);return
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
            if not started:self.send_error(404 if isinstance(e,PermissionError) else 502)
        finally:
            try:
                if channel is not None:channel.close()
            finally:self.server.websocket_slots.release()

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
