"""Loopback HTTPS-origin application gateway, admitted separately by the operator.
Reuse the bounded HTTP handler and relay. Never expose the control plane or raw
PostgreSQL transport. No serving fallback when a committed grant is absent.
"""
from pathlib import Path
import re
import hosted_application_http as app_http
import hosted_gateway as gateway
from hosted_fast_gateway import LineProcess
import production_runtime as runtime
import production_route_grants as route_grants
from fenced_state import require

PORT=33109

class Routes:
    def __init__(self,domain,home,uid):
        self.domain,self.home,self.uid=domain,Path(home),uid
    def config(self):
        cfg=runtime.read_config()
        require(cfg['publicDomain']==self.domain,'HOSTING_ROUTE_DOMAIN_CHANGED')
        return cfg
    def lookup(self,host):
        cfg=self.config()
        return next((p for p,e in cfg['projects'].items() if e['host']==host),None)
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
        # Stable binding across a valid renewal. Expiry is checked on every read.
        return ('fenced',cfg['image'],cfg['revision'],self.domain,*[g[k] for k in sorted(route_grants.FIELDS-{'issuedAtMs','expiresAtMs'})])
    def fetch(self,host,project,method,path,frame):
        app_http.validate_request(frame,host,self.domain)
        require(frame['method']==method and frame['path']==path,'HOSTING_ROUTE_FRAME')
        selected=self.selected(host,project)
        if selected is None:return None
        cfg,root,g=selected
        d=runtime.docker(self.uid)
        info,_=runtime.verify_retained_runtime(cfg,project,root,d,committed_only=True)
        cid=info.get('Id');require(isinstance(cid,str) and re.fullmatch(r'[a-f0-9]{64}',cid),'HOSTING_ROUTE_CONTAINER_ID')
        # Recheck after Docker inspection. The outer HTTP handler also checks
        # the grant binding again after the bounded application response.
        if self.guard(host,project)!=('fenced',cfg['image'],cfg['revision'],self.domain,*[g[k] for k in sorted(route_grants.FIELDS-{'issuedAtMs','expiresAtMs'})]):return None
        channel=LineProcess(d+['exec','-i',cid,'node','-e',app_http.RELAY_PROGRAM,frame['origin']],app_http.MAX_REPLY,16)
        try:return app_http.decode_response(channel.exchange(frame),self.domain)
        finally:channel.close()

def serve():
    cfg,p=runtime.guard();routes=Routes(cfg['publicDomain'],p.pw_dir,p.pw_uid)
    # Only the operator can launch this listener, never the restricted SSH key.
    # The existing handler bounds request/response bytes and concurrent workers.
    with gateway.Gateway(('127.0.0.1',PORT),{},fetch=routes.fetch,lookup=routes.lookup,guard=routes.guard,application_http=True,public_domain=routes.domain) as server:
        print('PRODUCTION_COMMITTED_GATEWAY_READY=127.0.0.1:'+str(PORT),flush=True)
        server.serve_forever()

if __name__=='__main__':serve()
