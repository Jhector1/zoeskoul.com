'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),https=require('node:https'),http=require('node:http');
const {execFileSync}=require('node:child_process');
const {authorityAddress,readAuthorityTls,assertServiceStorage}=require('./zoebuild-production-services.cjs');
const {createAuthorityGateway,AUTHORITY_PATH}=require('./zoebuild-private-authority-gateway.cjs');
test('authority uses an exact RFC1918 host and fixed private port',()=>{
 for(const h of ['10.10.0.2','172.16.0.1','172.31.255.254','192.168.1.1'])a.equal(authorityAddress(h+':33004'),h);
 for(const h of [undefined,'localhost:33004','127.0.0.1:33004','0.0.0.0:33004','172.32.0.1:33004','8.8.8.8:33004','10.10.0.2:3004','10.10.0.2:33004/','[::1]:33004','10.010.0.2:33004'])a.throws(()=>authorityAddress(h));
});
test('storage rejects noncanonical mount configuration before filesystem access',()=>{
 for(const env of [{},{ZOEBUILD_APP_DB_RECOVERY_ARCHIVE_DIR:'/tmp/recovery',TMPDIR:'/var/lib/zoebuild/scratch'},{ZOEBUILD_APP_DB_RECOVERY_ARCHIVE_DIR:'/var/lib/zoebuild/recovery',TMPDIR:'/tmp'}])a.throws(()=>assertServiceStorage(env));
});
test('production TLS endpoint validates certificate IP, refuses incorrect authority and forwarded headers, never proxies editor',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'zb-authority-tls-test-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const ip='10.10.0.2',host=ip+':33004';
 fs.writeFileSync(root+'/openssl.cnf','[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=fixture\n[ext]\nsubjectAltName=IP:'+ip+'\n');
 execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-config',root+'/openssl.cnf','-keyout',root+'/key.pem','-out',root+'/cert.pem'],{stdio:'ignore'});
 fs.copyFileSync(root+'/cert.pem',root+'/ca.pem');const tlsOptions=readAuthorityTls(host,root);
 a.throws(()=>readAuthorityTls('10.10.0.3:33004',root));
 a.throws(()=>createAuthorityGateway({handleAuthority:()=>{},authorityHost:host,tlsOptions}));
 let calls=0;
 const gateway=createAuthorityGateway({authorityHost:host,privateOnly:true,tlsOptions,handleAuthority:async req=>{calls++;a.equal(req.url,'https://'+host+AUTHORITY_PATH);return Response.json({ok:false},{status:req.headers.get('x-zoebuild-preview-authority')==='fixture'?200:403});}});
 await new Promise((ok,no)=>{gateway.once('error',no);gateway.listen(0,'127.0.0.1',ok);});t.after(()=>new Promise(ok=>{gateway.close(ok);gateway.closeAllConnections();}));
 const port=gateway.address().port;
 const request=(h,p,method='POST',extra={},expectedIp=ip,ca=tlsOptions.ca)=>new Promise((ok,no)=>{const req=https.request({hostname:'127.0.0.1',port,method,path:p,agent:false,ca,checkServerIdentity:(_,cert)=>require('node:tls').checkServerIdentity(expectedIp,cert),headers:{host:h,'content-length':2,...extra}},res=>{res.resume();res.on('end',()=>ok(res.statusCode));});req.on('error',no);req.end('{}');});
 a.equal(await request(host,AUTHORITY_PATH),403);
 a.equal(await request(host,AUTHORITY_PATH,'POST',{'x-zoebuild-preview-authority':'fixture'}),200);
 for(const [h,p,m,e] of [[host,'/','GET',{}],['editor.example',AUTHORITY_PATH,'POST',{}],[host,AUTHORITY_PATH+'?q=1','POST',{}],[host,AUTHORITY_PATH,'POST',{'x-forwarded-proto':'https'}],[host,AUTHORITY_PATH,'POST',{forwarded:'proto=https'}]])a.equal(await request(h,p,m,e),403);
 await a.rejects(request(host,AUTHORITY_PATH,'POST',{},'10.10.0.3'));
 await a.rejects(request(host,AUTHORITY_PATH,'POST',{},ip,[]));
 await a.rejects(new Promise((ok,no)=>{const req=http.request({hostname:'127.0.0.1',port,path:AUTHORITY_PATH,method:'POST'},res=>{res.resume();ok(res.statusCode);});req.on('error',no);req.end('{}');}));
 a.equal(calls,2);
});
