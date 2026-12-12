'use strict';
const http=require('node:http');
const https=require('node:https');
const {Readable}=require('node:stream');
const {pipeline}=require('node:stream/promises');
const AUTHORITY_PATH='/api/internal/build/preview-source-authority';
const MARKER='standalone-v1';
const marker='x-zoe-runner-authority';
function createAuthorityGateway({handleAuthority,authorityHost,editorPort=3004,privateOnly=false,tlsOptions}){
 if(typeof handleAuthority!=='function'||typeof authorityHost!=='string'||!/^[a-z0-9.-]+:[1-9][0-9]{0,4}$/.test(authorityHost))throw Error('PRIVATE_AUTHORITY_CONFIG_INVALID');
 if(tlsOptions&&!privateOnly)throw Error('PRIVATE_AUTHORITY_TLS_REQUIRES_ISOLATION');
 const pathOf=req=>{if(typeof req.url!=='string'||!req.url.startsWith('/')||req.url.startsWith('//'))return null;try{return new URL(req.url,'http://local.invalid');}catch{return null;}};
 const privateRequest=req=>req.headers.host===authorityHost;
 const deny=(res,status=403)=>{if(res.headersSent){res.destroy();return;}res.writeHead(status,{'content-type':'application/json','cache-control':'no-store, max-age=0','x-content-type-options':'nosniff',[marker]:MARKER});res.end('{"ok":false}');};
 const requestHeaders=req=>{const h={...req.headers};delete h[marker];delete h['x-zoebuild-preview-authority'];delete h['x-zoebuild-fly-receiver-authority'];return h;};
 const authority=async(req,res)=>{
  if(!privateRequest(req)||req.method!=='POST'||req.url!==AUTHORITY_PATH||req.headersDistinct?.host?.length!==1||((req.headersDistinct?.['x-zoebuild-preview-authority']?.length??0)>1)||((req.headersDistinct?.['x-zoebuild-fly-receiver-authority']?.length??0)>1)|| (req.headers['x-forwarded-host']!==undefined&&req.headers['x-forwarded-host']!==authorityHost)||(req.headers['x-forwarded-proto']!==undefined&&req.headers['x-forwarded-proto']!==(tlsOptions?'https':'http'))||(tlsOptions&&Object.keys(req.headers).some(k=>k==='forwarded'||k.startsWith('x-forwarded-'))))return deny(res);
  try{
   const headers=new Headers();for(const [k,v] of Object.entries(req.headers))if(v!==undefined)headers.set(k,Array.isArray(v)?v.join(', '):v);
   const request=new Request((tlsOptions?'https://':'http://')+authorityHost+AUTHORITY_PATH,{method:'POST',headers,body:Readable.toWeb(req),duplex:'half'});
   const reply=await handleAuthority(request);
   const h=Object.fromEntries(reply.headers);h[marker]=MARKER;
   res.writeHead(reply.status,h);
   if(reply.body)await pipeline(Readable.fromWeb(reply.body),res);else res.end();
  }catch{deny(res,503);}
 };
 const serve=(req,res)=>{
  const path=pathOf(req);if(!path)return deny(res,400);
  if(path.pathname===AUTHORITY_PATH||privateRequest(req))return void authority(req,res);
  if(privateOnly)return deny(res);
  // The local development editor and native preview retain their existing
  // public ingress. The exact private path is never forwarded to Next.js.
  const upstream=http.request({hostname:'127.0.0.1',port:editorPort,path:req.url,method:req.method,headers:requestHeaders(req)},reply=>{res.writeHead(reply.statusCode??502,reply.headers);reply.pipe(res);});
  upstream.on('error',()=>{if(!res.headersSent){res.writeHead(503,{'cache-control':'no-store'});res.end();}else res.destroy();});
  req.on('aborted',()=>upstream.destroy());res.on('close',()=>{if(!res.writableEnded)upstream.destroy();});req.pipe(upstream);
 };
 const server=tlsOptions?https.createServer(tlsOptions,serve):http.createServer(serve);
 server.on('upgrade',(req,socket,head)=>{
  const path=pathOf(req);if(privateOnly||!path||path.pathname===AUTHORITY_PATH||privateRequest(req)){socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');return;}
  const upstream=http.request({hostname:'127.0.0.1',port:editorPort,path:req.url,method:req.method,headers:requestHeaders(req)});
  upstream.on('upgrade',(reply,peer,first)=>{let raw=`HTTP/1.1 ${reply.statusCode} ${reply.statusMessage}\r\n`;for(let i=0;i<reply.rawHeaders.length;i+=2)raw+=`${reply.rawHeaders[i]}: ${reply.rawHeaders[i+1]}\r\n`;socket.write(raw+'\r\n');if(first.length)socket.write(first);if(head.length)peer.write(head);socket.on('error',()=>peer.destroy());peer.on('error',()=>socket.destroy());socket.on('close',()=>peer.destroy());peer.on('close',()=>socket.destroy());socket.pipe(peer).pipe(socket);});
  upstream.on('response',reply=>{reply.resume();socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');});upstream.on('error',()=>socket.destroy());socket.on('close',()=>upstream.destroy());upstream.end();
 });
 server.requestTimeout=60_000;server.headersTimeout=15_000;
 return server;
}
module.exports={createAuthorityGateway,AUTHORITY_PATH,MARKER};
