import http from 'node:http';
import https from 'node:https';
import {isIP} from 'node:net';
import {createHash} from 'node:crypto';

const HOST=/^p-([a-z2-7]{2,50})-([a-f0-9]{10})\.fly\.dev$/;
const SECRET=/^[a-f0-9]{64}$/;
const MAX_BODY=256*1024;
const METHODS=new Set(['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS']);
const HOP=new Set(['host','connection','proxy-connection','keep-alive','upgrade','te','trailer','transfer-encoding','proxy-authenticate','proxy-authorization','content-length','expect','forwarded','authorization','x-real-ip','cf-connecting-ip','true-client-ip']);
const AUTH='x-zoebuild-fly-transport';
const SITE='x-zoebuild-fly-host';
const IP='x-zoebuild-fly-client-ip';
export function validHost(host){
  const m=typeof host==='string'&&HOST.exec(host); if(!m)return false;
  let bits=0,v=0; const bytes=[];
  for(const ch of m[1]){v=(v<<5)|'abcdefghijklmnopqrstuvwxyz234567'.indexOf(ch);bits+=5;if(bits>=8){bytes.push((v>>>(bits-8))&255);bits-=8;v&=(1<<bits)-1;}}
  if(v!==0||Math.ceil(bytes.length*8/5)!==m[1].length)return false;
  const id=Buffer.from(bytes).toString('utf8');
  return /^[A-Za-z0-9_-]{1,31}$/.test(id)&&createHash('sha256').update(id).digest('hex').slice(0,10)===m[2];
}
function single(req,name){const v=req.headersDistinct[name];return v?.length===1?v[0]:null;}
function deny(res,status){if(res.headersSent){res.destroy();return;}res.writeHead(status,{'cache-control':'no-store','content-type':'text/plain; charset=utf-8'});res.end('Preview transport unavailable.');}
function secret(value){if(typeof value!=='string'||!SECRET.test(value))throw Error('INVALID_TRANSPORT_SECRET');return value;}
function safe(req){return METHODS.has(req.method)&&typeof req.url==='string'&&req.url.length<=4096&&req.url.startsWith('/')&&!req.url.startsWith('//')&&!/[#\r\n\\]/.test(req.url)&&!req.headers.upgrade;}
function headers(req){const result={};const nominated=new Set(String(req.headers.connection??'').split(',').map(x=>x.trim().toLowerCase()));for(const [k,v] of Object.entries(req.headers)){if(HOP.has(k)||nominated.has(k)||k.startsWith('x-forwarded-')||k.startsWith('x-zoebuild-')||k.startsWith('fly-')||k==='x-runner-secret'||k==='x-actor-key')continue;result[k]=v;}return result;}
async function body(req){const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>MAX_BODY){const e=Error('TOO_LARGE');e.status=413;throw e;}chunks.push(chunk);}return Buffer.concat(chunks);}
async function forward(req,res,{request,options,extra}){
  let data;try{data=await body(req);}catch(e){deny(res,e.status===413?413:400);return;}
  if(['GET','HEAD','OPTIONS'].includes(req.method)&&data.length){deny(res,400);return;}
  const outgoing={...headers(req),...extra,'content-length':String(data.length)};
  const upstream=request({...options,path:req.url,method:req.method,headers:outgoing,timeout:35000,agent:false},reply=>{
    const h={...reply.headers};const named=String(h.connection??'').split(',').map(x=>x.trim().toLowerCase());
    for(const k of [...HOP,...named])if(k!=='content-length')delete h[k];
    for(const k of Object.keys(h))if(k.startsWith('fly-')||k.startsWith('x-zoebuild-fly-')||k==='x-zoebuild-edge-auth'||k==='x-zoebuild-edge-ip')delete h[k];
    h['cache-control']='private, no-store';res.writeHead(reply.statusCode??502,h);reply.pipe(res);
  });
  upstream.on('error',()=>deny(res,502));upstream.on('timeout',()=>upstream.destroy());
  res.on('close',()=>{if(!res.writableEnded)upstream.destroy();});upstream.end(data);
}
// Fly-side adapter. Only a fixed HTTPS receiver is allowed; no caller-selected destination.
export function createGateway({host,origin,transportSecret,request=https.request}){
  if(!validHost(host))throw Error('INVALID_FLY_APP_HOST');secret(transportSecret);
  const target=new URL(origin);if(target.protocol!=='https:'||target.username||target.password||target.pathname!=='/'||target.search||target.hash||target.port)throw Error('INVALID_RECEIVER_ORIGIN');
  return (req,res)=>{if(single(req,'host')!==host){deny(res,421);return;}if(!safe(req)){deny(res,400);return;}
    const ip=single(req,'fly-client-ip');if(!ip||!isIP(ip)){deny(res,403);return;}
    if(req.url.split('?')[0]==='/_zoebuild_internal/health'){deny(res,404);return;}
    void forward(req,res,{request,options:{hostname:target.hostname,port:443,servername:target.hostname,rejectUnauthorized:true},extra:{host:target.hostname,[AUTH]:transportSecret,[SITE]:host,[IP]:ip}}).catch(()=>deny(res,502));
  };
}
// Origin-side adapter. Deploy only behind a verified TLS ingress, never expose the signer.
export function createReceiver({authorize,edgeSecret,signerHost,signerPort=8090,receiverHost,request=http.request}){
  secret(edgeSecret);if(!/^[a-z0-9][a-z0-9.-]*$/.test(signerHost)||!Number.isInteger(signerPort)||signerPort<1||signerPort>65535||!/^[a-z0-9][a-z0-9.-]*$/.test(receiverHost))throw Error('INVALID_RECEIVER_CONFIG');
  if(typeof authorize!=='function')throw Error('RECEIVER_AUTHORITY_REQUIRED');
  return async (req,res)=>{if(single(req,'host')!==receiverHost){deny(res,421);return;}if(!safe(req)){deny(res,400);return;}
    const host=single(req,SITE),key=single(req,AUTH),ip=single(req,IP);
    if(!validHost(host)||!key||!SECRET.test(key)||key===edgeSecret||!ip||!isIP(ip)){deny(res,403);return;}
    if(req.url.split('?')[0]==='/_zoebuild_internal/health'){deny(res,404);return;}
    let nonce=null;
    if(req.url.split('?')[0]==='/.well-known/zoebuild/fly-ready'){
      const match=/^\/\.well-known\/zoebuild\/fly-ready\?nonce=([a-f0-9]{64})$/.exec(req.url);
      if(req.method!=='GET'||!match||req.headers['transfer-encoding']||(req.headers['content-length']&&req.headers['content-length']!=='0')){deny(res,400);return;}
      nonce=match[1];
    }
    let authorized;try{authorized=await authorize({host,transportSecret:key,nonce});}catch{deny(res,503);return;}
    if(authorized===null){deny(res,403);return;}
    if(nonce!==null){
      const proof=authorized;if(typeof proof!=='string'||!SECRET.test(proof)){deny(res,503);return;}
      res.writeHead(200,{'content-type':'text/plain; charset=utf-8','cache-control':'private, no-store','content-length':'64'});res.end(proof);return;
    }
    if(authorized!==true){deny(res,503);return;}
    void forward(req,res,{request,options:{hostname:signerHost,port:signerPort},extra:{host,'x-zoebuild-edge-auth':edgeSecret,'x-zoebuild-edge-ip':ip}}).catch(()=>deny(res,502));
  };
}
export function serve(handler,port,bind){const s=http.createServer({maxHeaderSize:16384,requestTimeout:45000,headersTimeout:10000},handler);s.on('upgrade',(_req,socket)=>socket.destroy());s.listen(port,bind);return s;}
