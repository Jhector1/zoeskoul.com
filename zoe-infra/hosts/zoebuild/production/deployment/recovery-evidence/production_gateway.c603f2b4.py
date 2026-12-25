"""Loopback HTTPS-origin application gateway, admitted separately by the operator.
Reuse the bounded HTTP handler and relay. Never expose the control plane or raw
PostgreSQL transport. No serving fallback when a committed grant is absent.
"""
from pathlib import Path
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

class Routes:
    def __init__(self,domain,home,uid,edge_key=None):
        self.domain,self.home,self.uid=domain,Path(home),uid
        self.edge_key=edge_key
    def resolve_request(self,values,headers,method,path):
        # The reserved public origin cannot select an application without an
        # authenticated original host. Existing private transport remains scoped
        # to the original canonical-host contract, with no forwarding override.
        if len(values)!=1:return None
        has_transport=any(k.lower().startswith('x-zoebuild-publication-') for k in headers.keys())
        if values[0].lower()=='publish-origin.'+self.domain:
            public=authenticated_host(values,headers,method,path,self.domain,self.edge_key)
            if public is None:return None
            if public==PROBE_LABEL+'.'+self.domain:
                if method=='GET' and re.fullmatch(re.escape(PROBE_PATH)+r'\?nonce=[a-f0-9]{32}',path) and not any(headers.get_all(k) for k in ('Authorization','Cookie','Upgrade','Transfer-Encoding','Expect')) and headers.get_all('Content-Length',[]) in ([],['0']):return gateway.ORIGIN_PROBE
                return None
            if public in (self.domain,'publish-origin.'+self.domain,'connect.'+self.domain,'preview-origin.'+self.domain,'fallback.'+self.domain) or public.startswith(('p-','zb-origin-check-')) and public.endswith('.'+self.domain):return None
            values=[public]
            # Only the authenticated edge path can emit customer-domain redirects.
            # Resolve the same owner-bound current grant used to serve the app.
            try:
                host,public_origin=self.resolve(values,PORT)
                project=self.lookup(host);before=self.guard(host,project);selected=self.selected(host,project)
                if selected is None or before is None:
                    return None if public_origin is not None else self.resolve(values,PORT)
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
                    if method not in ('GET','HEAD') or headers.get_all('Upgrade') or headers.get_all('Transfer-Encoding') or headers.get_all('Expect') or headers.get_all('Content-Length',[]) not in ([],['0']):return None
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
            except (ValueError,RuntimeError,OSError):return None
        elif has_transport:return None
        try:return self.resolve(values,PORT)
        except (ValueError,RuntimeError):return None
    def config(self):
        cfg=runtime.read_config()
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
    with CommittedGateway(('127.0.0.1',PORT),{},fetch=routes.fetch,lookup=routes.lookup,guard=routes.guard,application_http=True,public_domain=routes.domain,host_parser=routes.resolve,stream_fetch=routes.stream_fetch,websocket_fetch=routes.websocket_fetch,request_host_parser=routes.resolve_request,document_branding=routes.document_branding,document_social_image=routes.document_social_image) as server:
        print('PRODUCTION_COMMITTED_GATEWAY_READY=127.0.0.1:'+str(PORT),flush=True)
        server.serve_forever()

if __name__=='__main__':serve()
