import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,copyFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {canonicalProjectHost} from './zoebuild-native-tls-ask.mjs';
// Exercise the exact development wrapper and HTTP transport. The shared signer
// core is independently pinned and its original suite runs on the real checkout.
test('development wrapper denies malformed direct callers and delegates the exact scoped request',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'zoe-dev-signer-test-'));
  let server;
  try{
    for(const name of ['zoebuild-native-commerce-signer.mjs','zoebuild-native-tls-ask.mjs'])await copyFile(fileURLToPath(new URL(name,import.meta.url)),join(dir,name));
    await writeFile(join(dir,'signer-core.mjs'),`export function createSignerHandler(){return (req,res)=>{res.writeHead(204);res.end()}}`);
    const {createDevCommerceHandler}=await import(pathToFileURL(join(dir,'zoebuild-native-commerce-signer.mjs')).href);
    server=createServer(createDevCommerceHandler({}));server.listen(0,'127.0.0.1');await once(server,'listening');
    const endpoint='/.well-known/zoebuild/commerce';const host=canonicalProjectHost('abc');
    for(const [path,method,h,ip,status] of [[endpoint,'POST',host,'127.0.0.1',204],[endpoint,'GET',host,'127.0.0.1',403],[endpoint+'?x=1','POST',host,'127.0.0.1',403],[endpoint,'POST','zoebuild-editor.localhost','127.0.0.1',403],[endpoint,'POST','evil.example','127.0.0.1',403],[endpoint,'POST',host,'10.0.0.1',403],[endpoint,'POST',host,null,403]]){
      const code=await new Promise((resolve,reject)=>{
        const req=server.address();import('node:http').then(({request})=>{const r=request({hostname:'127.0.0.1',port:req.port,path,method,headers:{Host:h,...(ip?{'x-zoebuild-edge-ip':ip}:{})}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode))});r.on('error',reject);r.end()});
      });assert.equal(code,status);
    }
  }finally{if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}await rm(dir,{recursive:true,force:true})}
});
