import unittest
from unittest.mock import patch
import hashlib
import hmac
import http.client
import ssl

import publication_canary as pc


class HostnameStatusTest(unittest.TestCase):
    host='my.customer.com'

    def fixture(self, path, token):
        self.assertEqual(token,'fixture')
        self.calls.append(path)
        if path.startswith('/zones?'):
            result=[{'name':pc.pf.PREVIEW_ZONE,'id':pc.ZONE,'account':{'id':pc.ACCOUNT},'status':'active'}]
        elif path==pc.SAAS_HOST_QUERY+self.host+'&per_page=5':
            result=self.hostnames
        elif path.startswith(pc.DNS+'?'):
            result=[dict(pc.SAAS_DNS_BODY)]
        elif path==pc.SAAS_FALLBACK:
            result={'origin':pc.SAAS_CONNECT,'status':'active'}
        elif path==pc.ROUTES:
            result=self.routes
        elif path==pc.WORKER+'/settings':
            result={'bindings':[{'name':k,'type':'plain_text','text':v} for k,v in self.vars.items()]+
                    [{'name':'PUBLICATION_EDGE_SECRET','type':'secret_text','text':'must-not-appear'}]}
        else:
            self.fail(path)
        return {'success':True,'result':result}

    def setUp(self):
        self.calls=[]
        self.hostnames=[{'hostname':self.host,'ssl':{'status':'active'},'status':'active'}]
        self.routes=[{'pattern':pc.SAAS_CATCHALL,'script':pc.SCRIPT}]
        self.vars={'CUSTOM_HOSTNAME_MODE':'cloudflare-saas-v1',
                   'PUBLISHED_ROUTING_MODE':pc.SAAS_ROUTING_MODE,'PUBLISH_ORIGIN_HOST':pc.pf.PUBLISH_ORIGIN}
        self.probes=[]

    def probe(self,host,key):
        self.probes.append((host,key))
        return {'tls':'verified','status':200 if key else None,'html':bool(key),'response':'http' if key else 'unconfirmed'}

    def test_existing_hostname_and_ssl_do_not_imply_public_response(self):
        result=pc.saas_hostname_status('fixture',self.host,'a'*64,self.fixture,self.probe)
        self.assertTrue(result['providerChecksPassed'])
        self.assertFalse(result['publicRootHtml200'])
        self.assertTrue(result['authenticatedOriginRootHtml200'])
        self.assertNotIn('must-not-appear',str(result))
        self.assertNotIn('a'*64,str(result))
        self.assertEqual(len(self.calls),6)
        self.assertEqual(self.probes,[(self.host,None),(self.host,'a'*64)])

    def test_missing_catchall_and_wrong_worker_binding(self):
        self.routes=[]
        self.vars['CUSTOM_HOSTNAME_MODE']='disabled'
        result=pc.saas_hostname_status('fixture',self.host,request=self.fixture,probe=self.probe)
        self.assertFalse(result['providerChecksPassed'])
        self.assertFalse(result['checks']['catchallActive'])
        self.assertFalse(result['checks']['customHostnameMode'])
        self.assertIsNone(result['authenticatedOriginRootHtml200'])

    def test_provider_not_enrolled_or_mismatched_never_probes(self):
        for records in ([],[{'hostname':'other.customer.com'}],self.hostnames*2):
            self.hostnames=records
            with self.assertRaisesRegex(ValueError,'SAAS_STATUS_HOST_NOT_ENROLLED'):
                pc.saas_hostname_status('fixture',self.host,request=self.fixture,probe=self.probe)
        self.assertFalse(self.probes)

    def test_invalid_hosts_never_request(self):
        for host in ('https://my.customer.com','127.0.0.1','my.customer.com:443','my/customer.com',
                     'connect.zoebuild.site','a..com','xn--foo.com','my.customer.com?x=1'):
            with self.assertRaisesRegex(ValueError,'SAAS_STATUS_HOST_INVALID'):
                pc.saas_hostname_status('fixture',host,request=self.fixture,probe=self.probe)
        self.assertFalse(self.calls)

    def test_direct_origin_proof_and_no_redirect_follow(self):
        host=self.host
        key='1'*64
        class Response:
            status=302
            def getheader(self,name,default=None):return default
        class Connect:
            def __init__(self,target,port,timeout,context):
                assert target==pc.pf.PUBLISH_ORIGIN and port==443 and timeout==15
                assert context.verify_mode==ssl.CERT_REQUIRED and context.check_hostname
            def request(self,method,path,headers):
                assert method=='GET'
                stamp=headers['x-zoebuild-publication-timestamp']
                message='\n'.join(('publication-origin-v1',pc.pf.PUBLISH_ORIGIN,host,'GET',path,stamp,'-'))
                assert headers['x-zoebuild-publication-host']==host
                assert hmac.compare_digest(headers['x-zoebuild-publication-proof'],hmac.new(key.encode(),message.encode(),hashlib.sha256).hexdigest())
            def getresponse(self):return Response()
            def close(self):pass
        self.assertEqual(pc.status_http(host,key,Connect)['status'],302)

    def test_http_protocol_error_does_not_become_success(self):
        def connect(*args,**kwargs):raise http.client.BadStatusLine('private response')
        result=pc.status_http(self.host,connect=connect)
        self.assertEqual(result,{'status':None,'tls':'unconfirmed','response':'unconfirmed'})

    def test_tls_error_classified_without_disabling_verification(self):
        def connect(*args,**kwargs):raise ssl.SSLCertVerificationError('private error')
        self.assertEqual(pc.status_http(self.host,connect=connect)['tls'],'failed')

    def test_exact_lookup_is_read_only_in_api_scope(self):
        path=pc.SAAS_HOST_QUERY+self.host+'&per_page=5'
        with patch.object(pc.urllib.request,'build_opener',side_effect=OSError('offline')) as opener:
            with self.assertRaisesRegex(ValueError,'CANARY_PROVIDER_OUTCOME_UNCONFIRMED'):
                pc.api(path,'fixture')
            self.assertEqual(opener.call_count,1)
            with self.assertRaisesRegex(ValueError,'CANARY_API_SCOPE'):
                pc.api(path,'fixture','POST')
            self.assertEqual(opener.call_count,1)


if __name__=='__main__':unittest.main()
