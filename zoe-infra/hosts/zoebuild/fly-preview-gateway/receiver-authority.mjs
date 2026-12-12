import https from 'node:https';
import {isIP} from 'node:net';
import {checkServerIdentity} from 'node:tls';
// Fixed Compose service alias; never use an ephemeral container address or host NAT.
const DESTINATION='zoebuild-private-authority';
const PATH='/api/internal/build/preview-source-authority';
const HEX=/^[a-f0-9]{64}$/;
// Only the existing private TLS authority; no configurable public destinations.
export function createReceiverAuthority({authorityHost,ca,credential,request=https.request}){
 const m=typeof authorityHost==='string'&&/^([0-9.]+):33004$/.exec(authorityHost);
 if(!m||isIP(m[1])!==4||!Buffer.isBuffer(ca)||!ca.length||!HEX.test(credential??''))throw Error('INVALID_RECEIVER_AUTHORITY_CONFIG');
 const [a,b]=m[1].split('.').map(Number);
 if(!(a===10||a===172&&b>=16&&b<=31||a===192&&b===168))throw Error('INVALID_RECEIVER_AUTHORITY_ADDRESS');
 return input=>new Promise((resolve,reject)=>{
  const data=Buffer.from(JSON.stringify({flyReceiverTransport:input}));
  if(data.length>1024){reject(Error('INVALID_RECEIVER_AUTHORITY_REQUEST'));return;}
  let timer;const fail=()=>{clearTimeout(timer);reject(Error('RECEIVER_AUTHORITY_UNAVAILABLE'));};
  const req=request({hostname:DESTINATION,family:4,port:33004,path:PATH,method:'POST',ca,rejectUnauthorized:true,minVersion:'TLSv1.2',agent:false,checkServerIdentity:(_name,cert)=>checkServerIdentity(m[1],cert),headers:{host:authorityHost,'content-type':'application/json','content-length':String(data.length),'x-zoebuild-fly-receiver-authority':credential}},res=>{
   let size=0;const chunks=[];
   res.on('data',c=>{size+=c.length;if(size>512){res.destroy();fail();}else chunks.push(c);});
   res.on('error',fail);res.on('aborted',fail);
   res.on('end',()=>{clearTimeout(timer);try{
    if(res.headers['x-zoe-runner-authority']!=='standalone-v1')throw Error();
    if(res.statusCode===403){resolve(null);return;}
    if(res.statusCode!==200)throw Error();
    const result=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(result.ok!==true||Object.keys(result).sort().join(',')!=='ok,proof')throw Error();
    if(input.nonce===null&&result.proof===null){resolve(true);return;}
    if(input.nonce!==null&&typeof result.proof==='string'&&HEX.test(result.proof)){resolve(result.proof);return;}
    throw Error();
   }catch{fail();}});
  });
  timer=setTimeout(()=>{req.destroy();fail();},4000);req.on('error',fail);req.end(data);
 });
}
