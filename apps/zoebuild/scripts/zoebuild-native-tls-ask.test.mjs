import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createTLSAskServer,permittedTLSHost,canonicalProjectHost} from './zoebuild-native-tls-ask.mjs';
test('canonical project host authorization, never wildcard issuance',()=>{
  for(const id of ['abc','a','A-Z_123','x'.repeat(31),'zoebuild_readiness_probe']){
    const h=canonicalProjectHost(id);assert.equal(permittedTLSHost(h),true);
    assert.equal(permittedTLSHost(h.replace(/[0-9a-f]\.localhost$/,'g.localhost')),false);
  }
  for(const h of ['localhost','evil.example','*.localhost','p-mfrgg-ba7816bf8e.localhost','ZOEBUILD-EDITOR.localhost','zoebuild-editor.localhost.evil.example'])assert.equal(permittedTLSHost(h),false);
  assert.equal(permittedTLSHost('zoebuild-editor.localhost'),true);
});
test('actual HTTP ask endpoint accepts only the exact method, query and canonical host',async()=>{
  const server=createTLSAskServer();server.listen(0,'127.0.0.1');await once(server,'listening');
  try{
    const base=`http://127.0.0.1:${server.address().port}`;
    for(const [path,method,status] of [['/allow?domain=zoebuild-editor.localhost','GET',200],['/allow?domain='+canonicalProjectHost('abc'),'GET',200],['/allow?domain=evil.example','GET',403],['/allow?domain=zoebuild-editor.localhost&domain=evil.example','GET',403],['/allow?domain=zoebuild-editor.localhost','POST',403],['/other?domain=zoebuild-editor.localhost','GET',403]]){
      const r=await fetch(base+path,{method});assert.equal(r.status,status);assert.equal(r.headers.get('cache-control'),'no-store');await r.arrayBuffer();
    }
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
test('Caddy routes retain canonical authority/HMR and sanitize proof and edge headers',async()=>{
  const {readFile}=await import('node:fs/promises');const c=await readFile(new URL('./zoebuild-native-ingress.Caddyfile',import.meta.url),'utf8');
  assert.match(c,/bind 127\.0\.0\.1\n/);assert.match(c,/strict_sni_host on/);assert.match(c,/ask http:\/\/127\.0\.0\.1:19123\/allow/);
  assert.equal((c.match(/reverse_proxy 127\.0\.0\.1:33004/g)||[]).length,2);assert.equal((c.match(/reverse_proxy 127\.0\.0\.1:18090/g)||[]).length,1);
  assert.match(c,/reverse_proxy 127\.0\.0\.1:80 \{/);assert.doesNotMatch(c,/127\.0\.0\.1:(13004|18080)/);
  const h=c.slice(c.indexOf('handle @nativeCommerce'),c.indexOf('@preview host'));
  assert.match(h,/max_size 16KB/);assert.match(h,/header_up X-ZoeBuild-Edge-Auth \{\$ZOEBUILD_EDGE_SHARED_SECRET\}/);assert.match(h,/header_up X-ZoeBuild-Edge-IP \{http.request.remote.host\}/);
  for(const segment of [c.slice(c.indexOf('handle @hmr'),c.indexOf('@editor host')),c.slice(c.indexOf('handle @editor'),c.indexOf('@nativeCommerce {')),c.slice(c.indexOf('handle @preview'))])for(const name of ['Buyer-IP','Buyer-IP-Timestamp','Buyer-IP-Signature','Edge-Auth','Edge-IP'])assert.ok(segment.includes('header_up -X-ZoeBuild-'+name+'\n'));
});
