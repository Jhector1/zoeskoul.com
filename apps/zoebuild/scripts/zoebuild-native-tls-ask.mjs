import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
const alphabet='abcdefghijklmnopqrstuvwxyz234567';
export function canonicalProjectHost(id){
 if(!/^[A-Za-z0-9_-]{1,31}$/.test(id))throw Error('INVALID_PROJECT');
 let bits=0,value=0,encoded='';
 for(const b of Buffer.from(id)){
  value=(value<<8)|b;bits+=8;
  while(bits>=5){encoded+=alphabet[(value>>>(bits-5))&31];bits-=5;}
  value&=bits===0?0:(1<<bits)-1;
 }
 if(bits)encoded+=alphabet[(value<<(5-bits))&31];
 return `p-${encoded}-${createHash('sha256').update(id).digest('hex').slice(0,10)}.localhost`;
}
export function permittedTLSHost(host){
 if(host==='zoebuild-editor.localhost')return true;
 const m=/^p-([a-z2-7]{2,50})-([a-f0-9]{10})\.localhost$/.exec(host??'');
 if(!m)return false;
 let bits=0,value=0;const bytes=[];
 for(const c of m[1]){value=(value<<5)|alphabet.indexOf(c);bits+=5;if(bits>=8){bytes.push((value>>>(bits-8))&255);bits-=8;value&=bits===0?0:(1<<bits)-1;}}
 try{return canonicalProjectHost(new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(bytes)))===host;}catch{return false;}
}
export function createTLSAskServer(){
 const server=createServer((req,res)=>{
  let allowed=false;
  try{const u=new URL(req.url,'http://127.0.0.1:9123');allowed=req.method==='GET'&&u.pathname==='/allow'&&[...u.searchParams.keys()].join(',')==='domain'&&permittedTLSHost(u.searchParams.get('domain'));}catch{}
  res.writeHead(allowed?200:403,{'Cache-Control':'no-store'});res.end();
 });
 return server;
}
