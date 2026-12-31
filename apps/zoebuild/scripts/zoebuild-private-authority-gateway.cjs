'use strict';
const http=require('node:http');
const https=require('node:https');
const {Readable}=require('node:stream');
const {pipeline}=require('node:stream/promises');
const AUTHORITY_PATH='/api/internal/build/preview-source-authority';
const HOSTING_PATH='/api/internal/build/hosting-command';
const MARKER='standalone-v1';
const marker='x-zoe-runner-authority';
function createAuthorityGateway({handleAuthority,handleHosting,authorityHost,editorPort=3004,privateOnly=false,tlsOptions}){
 if(typeof handleAuthority!=='function'||typeof authorityHost!=='string'||!/^[a-z0-9.-]+:[1-9][0-9]{0,4}$/.test(authorityHost))throw Error('PRIVATE_AUTHORITY_CONFIG_INVALID');
 if(tlsOptions&&!privateOnly)throw Error('PRIVATE_AUTHORITY_TLS_REQUIRES_ISOLATION');
 const pathOf=req=>{if(typeof req.url!=='string'||!req.url.startsWith('/')||req.url.startsWith('//'))return null;try{return new URL(req.url,'http://local.invalid');}catch{return null;}};
 const privateRequest=req=>req.headers.host===authorityHost;
 const deny=(res,status=403)=>{if(res.headersSent){res.destroy();return;}res.writeHead(status,{'content-type':'application/json','cache-control':'no-store, max-age=0','x-content-type-options':'nosniff',[marker]:MARKER});res.end('{"ok":false}');};
 const requestHeaders=req=>{const h={...req.headers};delete h[marker];delete h['x-hosting-proof'];delete h['x-hosting-time'];delete h['x-zoebuild-preview-authority'];delete h['x-zoebuild-fly-receiver-authority'];delete h['x-zoebuild-database-browser-authority'];return h;};
 const authority=async(req,res)=>{
  const hosting=req.url===HOSTING_PATH&&privateOnly&&tlsOptions&&typeof handleHosting==='function';
  if(!privateRequest(req)||req.method!=='POST'||(!hosting&&req.url!==AUTHORITY_PATH)||req.headersDistinct?.host?.length!==1||((req.headersDistinct?.['x-zoebuild-preview-authority']?.length??0)>1)||((req.headersDistinct?.['x-zoebuild-fly-receiver-authority']?.length??0)>1)||((req.headersDistinct?.['x-zoebuild-database-browser-authority']?.length??0)>1)|| (req.headers['x-forwarded-host']!==undefined&&req.headers['x-forwarded-host']!==authorityHost)||(req.headers['x-forwarded-proto']!==undefined&&req.headers['x-forwarded-proto']!==(tlsOptions?'https':'http'))||(tlsOptions&&Object.keys(req.headers).some(k=>k==='forwarded'||k.startsWith('x-forwarded-'))))return deny(res);
  try{
   const headers=new Headers();for(const [k,v] of Object.entries(req.headers))if(v!==undefined)headers.set(k,Array.isArray(v)?v.join(', '):v);
   const request=new Request((tlsOptions?'https://':'http://')+authorityHost+req.url,{method:'POST',headers,body:Readable.toWeb(req),duplex:'half'});
   const reply=await (hosting?handleHosting:handleAuthority)(request);
   const h=Object.fromEntries(reply.headers);h[marker]=MARKER;
   res.writeHead(reply.status,h);
   if(reply.body)await pipeline(Readable.fromWeb(reply.body),res);else res.end();
  }catch{deny(res,503);}
 };
 // Track application work independently of HTTP transport. A disconnected
 // client is not evidence that an accepted authority operation has finished.
 const active=new Set(),sockets=new Set();
 let draining=false,drainPromise=null,drainCheck=()=>{};
 const serve=(req,res)=>{
  if(draining){res.setHeader('connection','close');res.writeHead(503,{'cache-control':'no-store','retry-after':'1',[marker]:MARKER});res.end('{"ok":false}');return;}
  const path=pathOf(req);if(!path)return deny(res,400);
  if(path.pathname===HOSTING_PATH||path.pathname===AUTHORITY_PATH||privateRequest(req)){
   if(!privateOnly)return void authority(req,res);
   const task={};active.add(task);
   // The task is held until the handler AND its response stream settle, even
   // when the underlying socket has already closed.
   void authority(req,res).finally(()=>{active.delete(task);drainCheck();}).catch(()=>{res.destroy();});
   return;
  }
  if(privateOnly)return deny(res);
  // The local development editor and native preview retain their existing
  // public ingress. The exact private path is never forwarded to Next.js.
  const upstream=http.request({hostname:'127.0.0.1',port:editorPort,path:req.url,method:req.method,headers:requestHeaders(req)},reply=>{res.writeHead(reply.statusCode??502,reply.headers);reply.pipe(res);});
  upstream.on('error',()=>{if(!res.headersSent){res.writeHead(503,{'cache-control':'no-store'});res.end();}else res.destroy();});
  req.on('aborted',()=>upstream.destroy());res.on('close',()=>{if(!res.writableEnded)upstream.destroy();});req.pipe(upstream);
 };
 const serverOptions=privateOnly?{connectionsCheckingInterval:1000}:{};
 const server=tlsOptions?https.createServer({...tlsOptions,...serverOptions},serve):http.createServer(serverOptions,serve);
 if(privateOnly){
  server.on('connection',socket=>{sockets.add(socket);socket.once('close',()=>{sockets.delete(socket);drainCheck();});drainCheck();});
  // Shorten only the cadence at which Node checks existing request/header
  // timeouts. Do not impose a new timeout on an accepted database operation.
  server.authorityDrainStatus=()=>({draining,activeRequests:active.size,connections:sockets.size});
  server.drainAuthority=()=>{
   if(drainPromise)return drainPromise;
   draining=true;
   drainPromise=new Promise((resolve,reject)=>{
    let closed=false,settleTimer;
    drainCheck=()=>{
     if(active.size!==0)return;
     if(closed&&sockets.size===0){clearTimeout(settleTimer);drainCheck=()=>{};resolve();return;}
     server.closeIdleConnections();
     // A raw TCP/TLS handshake or an idle transport must not hold the
     // shutdown open indefinitely. Only retire transports AFTER every
     // accepted authority handler has finished, with admission closed.
     if(!settleTimer)settleTimer=setTimeout(()=>{settleTimer=undefined;if(active.size===0)for(const socket of sockets)socket.destroy();},1000);
    };
    server.close(error=>{if(error){clearTimeout(settleTimer);drainCheck=()=>{};reject(error);return;}closed=true;drainCheck();});
    server.closeIdleConnections();drainCheck();
   });
   return drainPromise;
  };
 }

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
