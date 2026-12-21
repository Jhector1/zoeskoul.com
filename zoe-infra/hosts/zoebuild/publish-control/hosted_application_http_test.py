import base64, http.client, io, json, os, subprocess, sys, threading, unittest
from email.message import Message
from pathlib import Path
from unittest.mock import patch
import hosted_application_http as a
import hosted_gateway as g
import hosted_fast_gateway as fast
import publication_runtime as pilot, control
H='alpha.sites.zoebuild.test'; P='project-alpha'; O='http://'+H

def frame(method='GET',path='/',headers=None,body=b''):
    return {'method':method,'path':path,'origin':O,'headers':headers or [],'body':base64.b64encode(body).decode()}

class Policy(unittest.TestCase):
    def test_method_body_and_origin(self):
        for method in ('GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS'): self.assertEqual(a.validate_request(frame(method),H)['method'],method)
        for f in (frame('CONNECT'),frame('GET',body=b'x'),frame('POST',headers=[['origin','http://other.test']]),{**frame(),'origin':'http://beta.sites.zoebuild.test'},frame(path='//evil.test'),frame(headers=[['host','evil.test']]),frame(headers=[['cookie','a=1'],['cookie','b=2']]),frame(headers=[['authorization','a\r\nb']])):
            with self.subTest(f=f),self.assertRaises(ValueError):a.validate_request(f,H)
    def test_request_headers_and_length(self):
        headers=Message();headers['Content-Length']='3';headers['Cookie']='sid=a';headers['Authorization']='Bearer b';headers['X-Forwarded-Host']='bad';headers['X-ZoeBuild-Application-Origin']='http://bad';headers['Connection']='close'
        self.assertEqual(a.from_http('POST','/api',H,headers,io.BytesIO(b'123')),frame('POST','/api',[['authorization','Bearer b'],['cookie','sid=a']],b'123'))
        for name,value in [('Content-Length','3'),('Transfer-Encoding','chunked'),('Expect','100-continue')]:
            dup=Message();dup['Content-Length']='3';dup[name]=value
            with self.assertRaises(ValueError):a.from_http('POST','/',H,dup,io.BytesIO(b'123'))
        with self.assertRaises(ValueError):a.from_http('POST','/',H,headers,io.BytesIO(b'12'))
    def test_response_cookies_and_headers(self):
        r=(201,'application/json','/home',b'{}',[['set-cookie','sid=abc; Path=/; HttpOnly; SameSite=Lax'],['set-cookie','csrf=z; Path=/'],['etag','"v1"']])
        self.assertEqual(a.decode_response(a.encode_response(r)),r)
        for item in ([['set-cookie','sid=x; Domain=.sites.zoebuild.test']],[['set-cookie','sid=x; dOmAiN = foo']],[['connection','close']],[['etag','x\nY']],[['etag','a'],['etag','b']]):
            with self.assertRaises(ValueError):a.encode_response((200,'text/plain','',b'',item))
        with self.assertRaises(ValueError):a.encode_response((302,'text/plain','https://evil.test',b'',[]))
    def test_tanstack_server_function_protocol_headers(self):
        path='/_serverFn/'+'a'*64
        headers=Message();headers['X-TSR-ServerFn']='true';headers['Cookie']='sid=a';headers['X-ZoeBuild-Application-Origin']='http://bad'
        headers['Content-Length']='2'
        buffered=a.from_http('POST',path,H,headers,io.BytesIO(b'{}'))
        self.assertEqual(dict(buffered['headers']),{'cookie':'sid=a','x-tsr-serverfn':'true'})
        streamed=a.stream_request('POST',path,H,headers,'fixture.app')
        self.assertEqual(dict(streamed['headers']),dict(buffered['headers']))
        for name in ('x-tss-serialized','x-tss-raw'):
            reply=[[name,'true'],['set-cookie','sid=abc; Path=/; Secure; HttpOnly']]
            value=(200,'application/json','',b'{}',reply)
            self.assertEqual(a.decode_response(a.encode_response(value,'fixture.app'),'fixture.app'),value)
            self.assertEqual(a.stream_response(json.dumps([200,'application/json','',reply]).encode(),'fixture.app')[-1],reply)
            for invalid in ('false','arbitrary','true, true'):
                with self.assertRaises(ValueError):a.encode_response((200,'application/json','',b'{}',[[name,invalid]]))
                with self.assertRaises(ValueError):a.stream_response(json.dumps([200,'application/json','',[[name,invalid]]]).encode(),'fixture.app')
        for bad in ('false','true, true','1'):
            h=Message();h['X-TSR-ServerFn']=bad
            with self.assertRaises(ValueError):a.from_http('GET',path,H,h,io.BytesIO())
            with self.assertRaises(ValueError):a.stream_request('GET',path,H,h,'fixture.app')
        headers['X-TSR-ServerFn']='true'
        with self.assertRaises(ValueError):a.from_http('POST',path,H,headers,io.BytesIO(b'{}'))
        with self.assertRaises(ValueError):a.stream_request('POST',path,H,headers,'fixture.app')
        self.assertNotIn('x-tsr-serverfn',a.WS_REQUEST_HEADERS)
    def test_legacy_worker_denies_application_dispatch(self):
        import tempfile
        with tempfile.TemporaryDirectory() as td:
            root=Path(td);legacy=root/'legacy';legacy.mkdir(mode=0o700);parent=root/'hosted-publish-dev';parent.mkdir(mode=0o700);(parent/P).mkdir(mode=0o700)
            with patch.object(pilot,'ROOT',legacy),patch.object(g,'configured',return_value=({'projectId':'legacy'},{H:P})),patch.object(control,'fenced_mode',return_value=False),patch.object(control,'pointer') as pointer:
                self.assertIsNone(g.worker(H,P,'POST','/',database_routes=True,application_fetch=lambda *_:self.fail('dispatched')));pointer.assert_not_called()

class Gateway(unittest.TestCase):
    def setUp(self):
        self.calls=[];self.grant=('fenced','v1')
        def fetch(host,project,method,path,f):
            self.calls.append((host,project,method,path,f))
            if path=='/revoked':self.grant=None
            if path=='/bad':return 200,'text/plain','',b'', [['set-cookie','sid=x; Domain=.sites.zoebuild.test']]
            return 201,'application/json','/next',b'{"ok":true}',[['set-cookie','sid=abc; Path=/; HttpOnly'],['set-cookie','csrf=def; Path=/']]
        self.server=g.Gateway(('127.0.0.1',0),{},fetch=fetch,lookup=lambda h:P if h==H else None,guard=lambda *_:self.grant,application_http=True)
        self.t=threading.Thread(target=self.server.serve_forever,kwargs={'poll_interval':.01},daemon=True);self.t.start();self.addCleanup(self.close)
    def close(self):self.server.shutdown();self.t.join(2);self.server.server_close()
    def request(self,method='POST',path='/api',headers=None,body=b'abc',host=H):
        c=http.client.HTTPConnection('127.0.0.1',self.server.server_port,timeout=2)
        try:
            c.request(method,path,body=body,headers={'Host':host,**(headers or {})});r=c.getresponse();return r.status,r.getheaders(),r.read()
        finally:c.close()
    def test_login_cookie_and_methods(self):
        for m in ('POST','PUT','PATCH','DELETE','OPTIONS'):
            status,hs,b=self.request(m,headers={'Cookie':'sid=old','Authorization':'Bearer app','Origin':O,'X-Forwarded-Host':'evil','Content-Type':'application/json'})
            self.assertEqual(status,201);self.assertEqual(len([v for k,v in hs if k.lower()=='set-cookie']),2);self.assertEqual(b,b'{"ok":true}');self.assertEqual(self.calls[-1][-1],frame(m,'/api',[['authorization','Bearer app'],['content-type','application/json'],['cookie','sid=old'],['origin',O]],b'abc'))
    def test_revoked_after_dispatch_not_retried(self):
        self.assertEqual(self.request(path='/revoked')[0],404);self.assertEqual(len(self.calls),1);self.assertEqual(self.request()[0],404);self.assertEqual(len(self.calls),1)
    def test_invalid_header_host_and_nonfenced(self):
        self.assertEqual(self.request(headers={'Origin':'http://evil.test'})[0],400)
        self.assertEqual(self.request(host='beta.sites.zoebuild.test')[0],404)
        self.grant=('legacy','x');self.assertEqual(self.request()[0],404);self.assertEqual(self.calls,[])
    def test_bad_cookie_fails_closed(self):self.assertEqual(self.request(path='/bad')[0],502)
    def test_head_has_no_body(self):self.assertEqual(self.request('HEAD',body=None)[2],b'')

if __name__=='__main__':unittest.main()
