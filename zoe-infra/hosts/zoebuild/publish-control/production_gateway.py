"""Loopback HTTPS-origin application gateway, admitted separately by the operator.
Reuse the bounded HTTP handler and relay. Never expose the control plane or raw
PostgreSQL transport. No serving fallback when a committed grant is absent.
"""
from pathlib import Path
from concurrent.futures import Future, TimeoutError as FutureTimeout
from collections import OrderedDict
from datetime import datetime
from email.utils import formatdate, parsedate_to_datetime
import threading
import hashlib
import hmac
import os
import re
import socket
import stat
import time
import hosted_application_http as app_http
import publication_http as gateway
from publication_http import LineProcess
import production_runtime as runtime
import production_route_grants as route_grants
from fenced_state import require

PORT=33109
EDGE_KEY=Path('/etc/zoebuild-hosting/publication-edge.key')
EDGE_HOST='x-zoebuild-publication-host'
EDGE_TIME='x-zoebuild-publication-timestamp'
EDGE_PROOF='x-zoebuild-publication-proof'
EDGE_HEADERS={EDGE_HOST,EDGE_TIME,EDGE_PROOF}
PROBE_LABEL='zb-origin-check-publication'
PROBE_PATH='/_zoebuild_origin_probe/v1'


def read_edge_key(path=EDGE_KEY):
    # Optional until the reviewed controller/Worker cutover. Root-managed,
    # readable only by the hosting service group; never passed to applications.
    for parent in path.parents:
        st=parent.lstat()
        require(stat.S_ISDIR(st.st_mode) and st.st_uid==0 and not st.st_mode&0o022,'HOSTING_PUBLICATION_KEY_PARENT')
    try:fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
    except FileNotFoundError:return None
    with os.fdopen(fd,'rb') as f:
        st=os.fstat(f.fileno())
        require(stat.S_ISREG(st.st_mode) and st.st_uid==0 and st.st_gid==os.getegid() and stat.S_IMODE(st.st_mode)==0o440 and st.st_nlink==1 and st.st_size==65,'HOSTING_PUBLICATION_KEY_FILE')
        raw=f.read(66)
    require(re.fullmatch(rb'[a-f0-9]{64}\n',raw) is not None,'HOSTING_PUBLICATION_KEY_FORMAT')
    return raw[:-1]


def edge_message(origin,host,method,path,stamp,upgrade):
    return '\n'.join(('publication-origin-v1',origin,host,method,path,stamp,'websocket' if upgrade else '-')).encode('ascii')


def authenticated_host(values,headers,method,path,domain,key,now=None):
    """None means denial, never a fallback to a forwarded hostname."""
    if len(values)!=1 or values[0]!='publish-origin.'+domain or key is None:return None
    if not isinstance(key,bytes) or re.fullmatch(rb'[a-f0-9]{64}',key) is None:return None
    transport={k.lower() for k in headers.keys() if k.lower().startswith('x-zoebuild-publication-')}
    if transport!=EDGE_HEADERS:return None
    pairs=[headers.get_all(k,[]) for k in (EDGE_HOST,EDGE_TIME,EDGE_PROOF)]
    if any(len(v)!=1 for v in pairs):return None
    host,stamp,proof=(v[0] for v in pairs)
    if not (host.isascii() and len(host)<=253 and re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+',host) and not any(label.startswith('xn--') for label in host.split('.')) and re.fullmatch(r'[1-9][0-9]{9}',stamp) and re.fullmatch(r'[a-f0-9]{64}',proof)):return None
    if abs((int(time.time()) if now is None else now)-int(stamp))>60:return None
    if method not in app_http.METHODS or not app_http.path_ok(path):return None
    if any(k.strip().lower() in EDGE_HEADERS for v in headers.get_all('Connection',[]) for k in v.split(',')):return None
    upgrades=headers.get_all('Upgrade',[])
    if upgrades and (len(upgrades)!=1 or upgrades[0].lower()!='websocket' or method!='GET'):return None
    expected=hmac.new(key,edge_message(values[0],host,method,path,stamp,bool(upgrades)),hashlib.sha256).hexdigest()
    return host if hmac.compare_digest(expected,proof) else None

# A narrow subset of workerSmokeCommand's static-before-fetch contract. Never
# infer public access from an extension alone, decode aliases or search R2.
CLIENT_MIME = {
    'js':'text/javascript', 'mjs':'text/javascript', 'css':'text/css',
    'svg':'image/svg+xml', 'png':'image/png', 'jpg':'image/jpeg',
    'jpeg':'image/jpeg', 'webp':'image/webp', 'mp4':'video/mp4',
    'ico':'image/x-icon', 'woff':'font/woff', 'woff2':'font/woff2',
    'm4a':'audio/mp4', 'pdf':'application/pdf',
}
ASSET_PATH = re.compile(r'/(assets/[A-Za-z0-9_-][A-Za-z0-9_.-]*|media/([0-9a-f]{24}))\.([a-z0-9]+)')

def asset_path(frame):
    path = frame['path'].partition('?')[0]
    match = ASSET_PATH.fullmatch(path)
    if not match or frame['method'] not in ('GET','HEAD') or frame['length'] != 0:
        return None
    ext = match[3]
    if ext not in CLIENT_MIME or '..' in path:
        return None
    # Older launchers pass audio and PDFs to the application. Only the
    # managed content-addressed public namespace is eligible for that repair.
    if ext in ('m4a','pdf') and not match[2]:
        return None
    return 'client'+path, match[2], CLIENT_MIME[ext]


def selection(headers, size, tag, modified, method):
    """Apply validators before ranges. Unsupported multipart requests get 200."""
    def timestamp(value):
        try:
            return int(parsedate_to_datetime(value).timestamp())
        except (TypeError, ValueError, OverflowError, OSError):
            return None

    def matches(value, weak=False):
        return value.strip() == '*' or any(
            (item.strip().removeprefix('W/') if weak else item.strip()) == tag
            for item in value.split(','))

    if 'if-match' in headers:
        if not matches(headers['if-match']):
            return 412, 0, 0
    elif 'if-unmodified-since' in headers:
        date = timestamp(headers['if-unmodified-since'])
        if date is not None and modified > date:
            return 412, 0, 0
    if 'if-none-match' in headers:
        if matches(headers['if-none-match'], weak=True):
            return 304, 0, 0
    elif 'if-modified-since' in headers:
        date = timestamp(headers['if-modified-since'])
        if date is not None and modified <= date:
            return 304, 0, 0
    full = 200, 0, size
    if method != 'GET' or 'range' not in headers:
        return full
    validator = headers.get('if-range', tag)
    if validator != tag and timestamp(validator) != modified:
        return full
    match = re.fullmatch(r'bytes=([0-9]*)-([0-9]*)', headers['range'], re.I)
    if not match or not any(match.groups()):
        return full
    first, last = match.groups()
    # Arbitrarily long decimal values cannot overflow a parser.
    def number(raw):
        digits = raw.lstrip('0')
        return int(digits or '0') if len(digits) <= 16 else size+1
    start = number(first) if first else max(0, size-number(last))
    end = min(number(last)+1, size) if first and last else size
    if start >= end:
        return 416, 0, 0
    return 206, start, end-start


class ClientAsset:
    def __init__(self, stream, identity, mime, tag, modified, authorized):
        self.stream, self.identity, self.mime = stream, identity, mime
        self.tag, self.modified, self.authorized = tag, modified, authorized

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.stream.close()

    def verify(self):
        require(runtime.runtime_core.file_identity(os.fstat(self.stream.fileno())) == self.identity,
                'HOSTING_ASSET_CHANGED')

    def send(self, handler, method, headers, check):
        self.verify()
        size = os.fstat(self.stream.fileno()).st_size
        status, offset, count = selection(headers, size, self.tag, self.modified, method)
        check()
        handler.asset_started = True
        handler.protocol_version = 'HTTP/1.1'
        handler.send_response(status)
        handler.send_header('Connection','close')
        handler.send_header('Content-Type',self.mime)
        handler.send_header('X-Content-Type-Options','nosniff')
        handler.send_header('Referrer-Policy','no-referrer')
        handler.send_header('Cache-Control','private, no-cache, must-revalidate, no-transform')
        handler.send_header('ETag',self.tag)
        handler.send_header('Last-Modified',formatdate(self.modified, usegmt=True))
        handler.send_header('Accept-Ranges','bytes')
        if status == 206:
            handler.send_header('Content-Range',f'bytes {offset}-{offset+count-1}/{size}')
        if status == 416:
            handler.send_header('Content-Range',f'bytes */{size}')
        if status != 304:
            handler.send_header('Content-Length',str(count))
        handler.end_headers()
        if method == 'HEAD':
            return
        self.stream.seek(offset)
        while count:
            data = self.stream.read(min(count,app_http.STREAM_CHUNK))
            require(data, 'HOSTING_ASSET_TRUNCATED')
            self.verify()
            check()
            handler.wfile.write(data)
            count -= len(data)


class ArtifactIndex:
    """One bounded metadata cache. Never cache grants or a running-container decision."""
    def __init__(self):
        self.lock = threading.Lock()
        self.entries = OrderedDict()
        self.verified = OrderedDict()

    def verify(self, key, name, stream, identity, digest):
        # File identity includes device, inode, mode, link count, length and
        # nanosecond change/modify times. Reopen with no-follow even on hits.
        token = (key, name, identity, digest)
        with self.lock:
            if token in self.verified:
                self.verified.move_to_end(token)
                return
        checksum = hashlib.sha256()
        for block in iter(lambda: stream.read(app_http.STREAM_CHUNK), b''):
            checksum.update(block)
        require(checksum.hexdigest() == digest and
                runtime.runtime_core.file_identity(os.fstat(stream.fileno())) == identity,
                'HOSTING_ASSET_DIGEST')
        with self.lock:
            self.verified[token] = True
            if len(self.verified) > 1024:
                self.verified.popitem(last=False)

    def digest(self, key, release, name):
        with self.lock:
            if key not in self.entries:
                # The same 64 MiB / 1000-file verification used by rollback.
                # Serialize cold loads and retain only per-file digests.
                files = runtime.retained_artifact_files(release, key[-1])
                self.entries[key] = {k:hashlib.sha256(v).hexdigest() for k,v in files.items()
                                     if k.startswith('client/')}
                del files
                if len(self.entries) > 8:
                    self.entries.popitem(last=False)
            self.entries.move_to_end(key)
            return self.entries[key].get(name)


def open_client(release, name, uid):
    # Walk from the private root with pinned directory descriptors. No
    # pathname substitutions between verification and the bytes sent.
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    parent = os.open(release, flags | os.O_DIRECTORY)
    try:
        st = os.fstat(parent)
        require(st.st_uid == uid and stat.S_IMODE(st.st_mode) == 0o700, 'HOSTING_ASSET_ROOT')
        for part in ('dist', *name.split('/')[:-1]):
            child = os.open(part, flags | os.O_DIRECTORY, dir_fd=parent)
            os.close(parent)
            parent = child
            st = os.fstat(parent)
            require(st.st_uid == uid and stat.S_IMODE(st.st_mode) == 0o555, 'HOSTING_ASSET_DIR')
        fd = os.open(name.split('/')[-1], flags, dir_fd=parent)
        return os.fdopen(fd,'rb')
    finally:
        os.close(parent)


class Routes:
    def __init__(self,domain,home,uid,edge_key=None):
        self.domain,self.home,self.uid=domain,Path(home),uid
        self.edge_key=edge_key
        self.assets = ArtifactIndex()
        self.batches = {}
        self.batch_lock = threading.Lock()
        self.config_reads = gateway.Capacity(1)
    def resolve_request(self,values,headers,method,path):
        # The reserved public origin cannot select an application without an
        # authenticated original host. Existing private transport remains scoped
        # to the original canonical-host contract, with no forwarding override.
        if len(values)!=1 or not isinstance(values[0],str) or not values[0].isascii():return None
        has_transport=any(k.lower().startswith('x-zoebuild-publication-') for k in headers.keys())
        if values[0].lower()=='publish-origin.'+self.domain:
            public=authenticated_host(values,headers,method,path,self.domain,self.edge_key)
            if public is None:return None
            if public==PROBE_LABEL+'.'+self.domain:
                if method=='GET' and re.fullmatch(re.escape(PROBE_PATH)+r'\?nonce=[a-f0-9]{32}',path) and not any(headers.get_all(k) for k in ('Authorization','Cookie','Upgrade','Transfer-Encoding','Expect')) and headers.get_all('Content-Length',[]) in ([],['0']):return gateway.ORIGIN_PROBE
                return None
            if public in (self.domain,'publish-origin.'+self.domain,'connect.'+self.domain,'preview-origin.'+self.domain,'fallback.'+self.domain) or public.startswith(('p-','zb-origin-check-')) and public.endswith('.'+self.domain):return None
            return self.resolve_redirect_request(public,headers,method,path)
        if has_transport:return None
        # The platform hostname already has a direct, private transport to
        # this loopback listener. Evaluate the same committed route grant as
        # the authenticated edge, without granting direct custom hosts any
        # additional redirect authority or trusting forwarded host headers.
        try:
            public=values[0].lower()
            app_http.canonical_host(public,self.domain)
        except (ValueError,RuntimeError):
            try:return self.resolve(values,PORT)
            except (ValueError,RuntimeError):return None
        return self.resolve_redirect_request(public,headers,method,path)
    def resolve_redirect_request(self,public,headers,method,path):
        # One redirect policy for both admitted platform transports and the
        # authenticated custom-domain transport. Never redirect an unbound,
        # expired or changed grant, or forward a mutation to a new origin.
        try:
            host,public_origin=self.resolve([public],PORT)
            project=self.lookup(host);before=self.guard(host,project);selected=self.selected(host,project)
            if selected is None or before is None:
                return None
            cfg,_,g=selected
            if self.grant_guard(cfg,g)!=before:return None
            if 'domainRedirects' in g:
                rules=route_grants.validate_domain_redirects(g['domainRedirects'],host,g['customHostnames'],self.domain)
                key=host if public_origin is None else public
                rule=next((r for r in rules if r[0]==key),None)
            else:
                target=g.get('redirectCustomHostname')
                rule=[public,target,'project'] if target and public!=target and public in g['customHostnames'] else None
            if rule:
                if not app_http.path_ok(path) or method not in ('GET','HEAD') or headers.get_all('Upgrade') or headers.get_all('Transfer-Encoding') or headers.get_all('Expect') or headers.get_all('Content-Length',[]) not in ([],['0']):return None
                _,target,kind=rule
                if kind=='project':
                    location=app_http.application_origin(host,self.domain) if target==host else 'https://'+target
                    expected=(host,None if target==host else location)
                    if self.resolve([location[8:]],PORT)!=expected:return None
                    location+=path
                else:
                    # No request path, query, body or credentials cross an
                    # unrelated origin. This is a browser redirect, never a fetch.
                    if any(headers.get_all(k) for k in ('Authorization','X-CSRF-Token','X-XSRF-Token')):return None
                    location='https://'+target+'/'
                if self.guard(host,project)!=before:return None
                return gateway.DomainRedirect(location)
            return host,public_origin
        except (ValueError,RuntimeError,OSError):return None
    def config(self):
        # Admission scans walk every project. Serialize scans and share only
        # the next scan with callers already waiting. Each selected route
        # still reads and validates its own current grant and fenced pointer.
        cfg=self.fresh_read('policy', self.config_reads, time.monotonic()+gateway.Policy.wait,
                            runtime.read_config)
        require(cfg['publicDomain']==self.domain,'HOSTING_ROUTE_DOMAIN_CHANGED')
        return cfg
    def lookup(self,host):
        cfg=self.config()
        return next((p for p,e in cfg['projects'].items() if e['host']==host),None)
    def resolve(self,values,port):
        require(len(values)==1 and isinstance(values[0],str) and values[0].isascii(),'HOSTING_PUBLIC_HOST_INVALID')
        public=values[0].lower();require(':' not in public,'HOSTING_PUBLIC_HOST_INVALID')
        try:return app_http.canonical_host(public,self.domain),None
        except ValueError:pass
        require(re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+',public) is not None,'HOSTING_PUBLIC_HOST_INVALID')
        cfg=self.config();matches=[]
        for project,entry in cfg['projects'].items():
            _,_,root=runtime.roots(self.home,project);runtime.private_dir(root)
            try:g=route_grants.read(root,entry)
            except (ValueError,RuntimeError,OSError):continue
            if public in g['customHostnames']:matches.append(entry['host'])
        require(len(matches)==1,'HOSTING_CUSTOM_ROUTE_UNAVAILABLE')
        return matches[0],'https://'+public
    def selected(self,host,project):
        cfg=self.config();entry=cfg['projects'].get(project)
        if entry is None or entry['host']!=host:return None
        _,_,root=runtime.roots(self.home,project)
        runtime.private_dir(root)
        try:g=route_grants.read(root,entry)
        except (ValueError,RuntimeError,OSError):return None
        return cfg,root,g
    def guard(self,host,project):
        selected=self.selected(host,project)
        if selected is None:return None
        cfg,_,g=selected
        return self.grant_guard(cfg,g)
    def grant_guard(self,cfg,g):
        # Stable binding across a valid renewal. Expiry is checked on every read.
        return ('fenced',cfg['image'],cfg['revision'],self.domain,*[g[k] for k in sorted(route_grants.FIELDS-{'issuedAtMs','expiresAtMs'})],g.get('redirectCustomHostname'),g.get('showZoeBuildBranding'),g.get('socialImagePath'),g.get('domainRedirects'))
    def document_branding(self,host,project,before):
        selected=self.selected(host,project)
        if selected is None:return False
        cfg,_,g=selected
        require(self.grant_guard(cfg,g)==before,'HOSTING_ROUTE_BRANDING_CHANGED')
        return g.get('showZoeBuildBranding') is True
    def document_social_image(self,host,project,before):
        selected=self.selected(host,project)
        if selected is None:return None
        cfg,root,g=selected
        require(self.grant_guard(cfg,g)==before,'HOSTING_ROUTE_SOCIAL_IMAGE_CHANGED')
        path=g.get('socialImagePath')
        if path is None:return None
        require(route_grants.public_social_image_path(path),'HOSTING_ROUTE_SOCIAL_IMAGE_PATH')
        # Never fetch a URL or private object. Only a file already included in
        # the selected immutable public client artifact can become metadata.
        # Publication has verified the exact artifact and its immutable modes.
        release=root/g['objectSha256'];client=release/'dist'/'client';target=client/path[1:]
        try:
            for parent in [release,release/'dist',client,*reversed([p for p in target.parents if p!=client and client in p.parents])]:
                st=parent.lstat()
                if not stat.S_ISDIR(st.st_mode) or st.st_uid!=self.uid or stat.S_IMODE(st.st_mode)!=(0o700 if parent==release else 0o555):return None
            st=target.lstat()
            if not stat.S_ISREG(st.st_mode) or st.st_uid!=self.uid or stat.S_IMODE(st.st_mode)!=0o444 or st.st_nlink!=1 or not 0<st.st_size<=runtime.runtime_core.MAX_FILE:return None
            # Only inspect the small image signature; do not read the whole
            # artifact per request. No public data is exposed by this check.
            fd=os.open(target,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
            with os.fdopen(fd,'rb') as f:
                if runtime.runtime_core.file_identity(os.fstat(f.fileno()))!=runtime.runtime_core.file_identity(st):return None
                prefix=f.read(16)
                if runtime.runtime_core.file_identity(os.fstat(f.fileno()))!=runtime.runtime_core.file_identity(st):return None
            ext=target.suffix.lower()
            valid=(ext=='.png' and prefix.startswith(b'\x89PNG\r\n\x1a\n') or ext in ('.jpg','.jpeg') and prefix.startswith(b'\xff\xd8\xff') or ext=='.gif' and prefix[:6] in (b'GIF87a',b'GIF89a') or ext=='.webp' and prefix[:4]==b'RIFF' and prefix[8:12]==b'WEBP')
            if not valid:return None
        except (FileNotFoundError,NotADirectoryError,OSError):return None
        require(self.guard(host,project)==before,'HOSTING_ROUTE_SOCIAL_IMAGE_CHANGED')
        return path
    def bound_runtime(self,host,project,before):
        selected=self.selected(host,project)
        if selected is None:return None
        cfg,root,_=selected;d=runtime.docker(self.uid)
        info,_=runtime.verify_retained_runtime(cfg,project,root,d,committed_only=True)
        cid=info.get('Id');require(isinstance(cid,str) and re.fullmatch(r'[a-f0-9]{64}',cid),'HOSTING_ROUTE_CONTAINER_ID')
        # Recheck the exact stable grant after Docker inspection.
        if self.guard(host,project)!=before:return None
        return d,cid
    def frame_allowed(self,host,project,frame):
        selected=self.selected(host,project)
        if selected is None:return False
        cfg,_,g=selected
        origins={app_http.application_origin(host,cfg['publicDomain']),*('https://'+name for name in g['customHostnames'])}
        return frame.get('origin') in origins
    def fetch(self,host,project,method,path,frame):
        require(self.frame_allowed(host,project,frame),'HOSTING_PUBLIC_ORIGIN_DENIED')
        canonical=app_http.application_origin(host,self.domain)
        app_http.validate_request(frame,host,self.domain,frame['origin'] if frame['origin']!=canonical else None)
        require(frame['method']==method and frame['path']==path,'HOSTING_ROUTE_FRAME')
        before=self.guard(host,project)
        if before is None:return None
        bound=self.bound_runtime(host,project,before)
        if bound is None:return None
        d,cid=bound
        channel=LineProcess(d+['exec','-i',cid,'node','-e',app_http.RELAY_PROGRAM,frame['origin']],app_http.MAX_REPLY,16)
        try:return app_http.decode_response(channel.exchange(frame),self.domain)
        finally:channel.close()
    def fresh_read(self,key,pool,deadline,read,window=0):
        # The waiting group is closed *before* the read begins. In particular,
        # no future request may reuse a previous Docker or policy decision.
        with self.batch_lock:
            batch = self.batches.get(key)
            leader = batch is None
            if leader:
                batch = self.batches[key] = Future()
        if leader:
            try:
                with pool.slot(deadline) as ok:
                    if window and ok:time.sleep(window)
                    with self.batch_lock:
                        del self.batches[key]
                    if not ok or time.monotonic()>=deadline:
                        raise gateway.QueueTimeout()
                    batch.set_result(read())
            except Exception as exc:
                batch.set_exception(exc)
        try:
            return batch.result(timeout=max(0,deadline-time.monotonic()))
        except FutureTimeout as exc:
            raise gateway.QueueTimeout() from exc

    def asset_fetch(self, host, project, frame, before):
        candidate = asset_path(frame)
        if candidate is None:
            return None
        name, prefix, mime = candidate
        selected = self.selected(host,project)
        if not selected or self.grant_guard(selected[0],selected[2]) != before or not self.frame_allowed(host,project,frame):
            raise PermissionError()
        _, root, grant = selected
        release = runtime.private_dir(root/grant['objectSha256'])
        key = (project, grant['fence'], grant['objectSha256'], grant['artifactHash'])
        digest = self.assets.digest(key,release,name)
        if digest is None or (prefix and not digest.startswith(prefix)):
            return None
        stream = open_client(release,name,self.uid)
        try:
            st = os.fstat(stream.fileno())
            require(stat.S_ISREG(st.st_mode) and st.st_uid == self.uid and st.st_nlink == 1 and
                    stat.S_IMODE(st.st_mode) == 0o444 and st.st_size <= runtime.runtime_core.MAX_FILE,
                    'HOSTING_ASSET_FILE')
            identity = runtime.runtime_core.file_identity(st)
            self.assets.verify(key,name,stream,identity,digest)
            tag = '"' + hashlib.sha256((':'.join(key)+':'+digest).encode()).hexdigest() + '"'
            modified = int(datetime.fromisoformat(grant['activatedAt']).timestamp())
            return ClientAsset(stream, identity, mime, tag, modified,
                               lambda pool,deadline: self.fresh_read(
                                   (host,project,repr(before)), pool, deadline,
                                   lambda: self.bound_runtime(host,project,before) is not None,
                                   gateway.Policy.inspection_window))
        except BaseException:
            stream.close()
            raise

    def stream_fetch(self,host,project,frame,before):
        require(self.frame_allowed(host,project,frame),'HOSTING_PUBLIC_ORIGIN_DENIED')
        bound=self.bound_runtime(host,project,before)
        if bound is None:return None
        d,cid=bound
        return gateway.StreamProcess(d+['exec','-i',cid,'node','-e',app_http.STREAM_RELAY_PROGRAM,frame['origin']])

    def websocket_fetch(self,host,project,frame,before):
        require(self.frame_allowed(host,project,frame),'HOSTING_PUBLIC_ORIGIN_DENIED')
        bound=self.bound_runtime(host,project,before)
        if bound is None:return None
        d,cid=bound
        return gateway.WebSocketProcess(d+['exec','-i',cid,'node','-e',app_http.WS_RELAY_PROGRAM,frame['origin']])


class CommittedGateway(gateway.Gateway):
    def server_bind(self):
        # Python 3.10 ignores TCPServer.allow_reuse_port. Set the option on
        # this private listener before bind so a replacement can join it.
        require(self.address_family == socket.AF_INET and self.server_address[0] == '127.0.0.1',
                'HOSTING_COMMITTED_GATEWAY_LOOPBACK_REQUIRED')
        self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1)
        super().server_bind()


def serve():
    cfg,p=runtime.guard();routes=Routes(cfg['publicDomain'],p.pw_dir,p.pw_uid,read_edge_key())
    # Only the operator can launch this listener, never the restricted SSH key.
    # The existing handler bounds request/response bytes and concurrent workers.
    with CommittedGateway(('127.0.0.1',PORT),{},fetch=routes.fetch,lookup=routes.lookup,guard=routes.guard,application_http=True,public_domain=routes.domain,host_parser=routes.resolve,stream_fetch=routes.stream_fetch,websocket_fetch=routes.websocket_fetch,request_host_parser=routes.resolve_request,document_branding=routes.document_branding,document_social_image=routes.document_social_image,asset_fetch=routes.asset_fetch) as server:
        print('PRODUCTION_COMMITTED_GATEWAY_READY=127.0.0.1:'+str(PORT),flush=True)
        server.serve_forever()

if __name__=='__main__':serve()
