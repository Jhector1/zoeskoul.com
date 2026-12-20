#!/usr/bin/env python3
"""Exact-host preview transport candidate. No provider writes or cutover."""
import argparse
import base64
import getpass
import hashlib
import hmac
import http.client
import json
import re
import secrets
import ssl
import sys
from pathlib import Path

ORIGIN='preview-origin.zoeskoul.com'
PROBE='/_zoebuild_internal/preview-transport-probe/v1'
FIXTURE='zoebuild-edge-canary'
DOMAIN=re.compile(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+')
HEX=re.compile(r'[a-f0-9]{64}')

def require(value,code):
    if not value:raise ValueError(code)

def identity(domain):
    require(isinstance(domain,str) and len(domain)<=189 and DOMAIN.fullmatch(domain) and not any(x.startswith('xn--') for x in domain.split('.')) and not re.fullmatch(r'[0-9.]+',domain),'DOMAIN_INVALID')
    require(domain!='zoeskoul.com' and not domain.endswith('.zoeskoul.com') and domain!='zoebuild.site' and domain!='fly.dev' and domain!='workers.dev','DOMAIN_NOT_PREVIEW_CANDIDATE')
    label='p-'+base64.b32encode(FIXTURE.encode()).decode().lower().rstrip('=')+'-'+hashlib.sha256(FIXTURE.encode()).hexdigest()[:10]
    return label+'.'+domain

def config(domain):
    host=identity(domain)
    return {'name':'zoebuild-preview-transport-canary','main':str(Path(__file__).resolve().with_name('preview-transport-canary.mjs')),'compatibility_date':'2026-12-14','workers_dev':False,'preview_urls':False,
        'vars':{'PREVIEW_DOMAIN':domain,'PREVIEW_ORIGIN_HOST':ORIGIN,'PREVIEW_EXACT_HOST':host,'PREVIEW_ROUTING_MODE':'transport-canary-v1','PUBLISHED_ROUTING_MODE':'disabled','CUSTOM_HOSTNAME_MODE':'disabled'}}

def pages_credential(key,host):
    return hmac.new(key.encode(),('pages-preview-edge-v1\n'+host).encode(),hashlib.sha256).hexdigest()

def expected(key,host,nonce):
    if host.endswith('.pages.dev'):key=pages_credential(key,host)
    return hmac.new(key.encode(), '\n'.join(['preview-transport-v1',ORIGIN,host,nonce]).encode(),hashlib.sha256).hexdigest().encode()

def fetch(host,path):
    conn=http.client.HTTPSConnection(host,timeout=15,context=ssl.create_default_context())
    try:
        conn.request('GET',path,headers={'Accept-Encoding':'identity','Cache-Control':'no-cache, no-store','User-Agent':'ZoeBuild-preview-transport-canary/1'})
        r=conn.getresponse()
        return r.status,r.getheader('cache-control',''),r.read(1025)
    finally:conn.close()

def check(domain,key,read=fetch,nonce=None):
    host=identity(domain);require(isinstance(key,str) and HEX.fullmatch(key),'KEY_FORMAT')
    nonce=nonce or secrets.token_hex(16);path=PROBE+'?nonce='+nonce
    status,_,_=read(ORIGIN,path)
    require(status in (403,404),'DIRECT_ORIGIN_NEGATIVE_UNPROVED')
    status,cache,body=read(host,path)
    require(status==200 and 'no-store' in cache.lower() and hmac.compare_digest(body,expected(key,host,nonce)),'SIGNED_TRANSPORT_PROBE_FAILED')
    status,_,_=read(host,'/')
    require(status==421,'CANARY_APPLICATION_ROUTE_NOT_DENIED')
    return host

def selftest():
    domain='preview.zoebuild.site';host=identity(domain);key='a'*64;nonce='b'*32
    def fixture(h,p):
        if h==ORIGIN:return 403,'no-store',b''
        if p=='/':return 421,'no-store',b''
        return 200,'private, no-store',expected(key,host,nonce)
    assert check(domain,key,fixture,nonce)==host
    c=config(domain);assert 'routes' not in c and c['vars']['PREVIEW_EXACT_HOST']==host and c['vars']['PREVIEW_ROUTING_MODE']=='transport-canary-v1'
    assert identity('pages.dev').endswith('.pages.dev')
    for replacement in [(200,'no-store',b''),(403,'',b''),(200,'no-store',b'bad')]:
        def bad(h,p):
            if h==ORIGIN:return fixture(h,p)
            return replacement
        try:check(domain,key,bad,nonce)
        except ValueError:pass
        else:raise AssertionError('INVALID_PROOF_ACCEPTED')
    print('PREVIEW_TRANSPORT_CANARY_SELF_TEST=PASS')

def main():
    p=argparse.ArgumentParser()
    p.add_argument('action',choices=['config','check','self-test'])
    p.add_argument('--domain')
    a=p.parse_args()
    if a.action=='self-test':selftest();return
    if a.action=='config':
        print(json.dumps({'host':identity(a.domain),'candidateConfig':config(a.domain),'cutoverAuthorized':False},indent=2));return
    require(sys.stdin.isatty(),'INTERACTIVE_TERMINAL_REQUIRED')
    key=getpass.getpass('Preview edge secret (not stored or printed): ')
    check(a.domain,key)
    print('PREVIEW_TRANSPORT_CANARY=PASS')
    print('BROWSER_ISOLATION_VERIFIED=NO HMR_VERIFIED=NO PREVIEW_CUTOVER_AUTHORIZED=NO')
    print('PROVIDER_MUTATED=NO PRODUCTION_MUTATED=NO')
if __name__=='__main__':
    try:main()
    except (ValueError,OSError,http.client.HTTPException) as e:
        print('PREVIEW_TRANSPORT_CANARY_FAILED='+ (str(e) if isinstance(e,ValueError) else type(e).__name__),file=sys.stderr);sys.exit(1)
