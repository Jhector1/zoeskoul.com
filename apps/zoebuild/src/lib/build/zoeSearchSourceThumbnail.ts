import {Resolver} from "node:dns/promises";
import {request} from "node:https";
import {isIP} from "node:net";

// Public search previews are best-effort. IPv6-only sites, private DNS,
// non-standard ports, and unsupported images fall back to the neutral card.
const MAX_HTML=256*1024,MAX_IMAGE=1024*1024,MAX_REDIRECTS=2;
export const ZOE_SOURCE_THUMBNAIL_TIMEOUT_MS=6000;
export function publicPreviewIpv4(ip:string):boolean{
 if(isIP(ip)!==4)return false;
 const [a,b,c]=ip.split(".").map(Number);
 return !(ip==="168.63.129.16"||a===0||a===10||a===127||a>=224||a===100&&b>=64&&b<=127||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&(b===168||b===0||b===88&&c===99)||a===198&&(b===18||b===19||b===51&&c===100)||a===203&&b===0&&c===113);
}
export function publicPreviewUrl(value:string,base?:string):URL|null{
 if(value.length>2048||/[\x00-\x20<>\\]/.test(value))return null;
 try{
  const u=new URL(value,base),host=u.hostname.toLowerCase().replace(/\.$/,"");
  if(u.protocol!=="https:"||u.username||u.password||u.port||!host.includes(".")||isIP(host)||host.includes(":")||!host.split(".").every(x=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(x)))return null;
  if(/(?:^|\.)(?:localhost|local|internal|test|invalid|example|onion|home|lan|arpa|zoebuild\.site|zoeskoul\.com)$/.test(host))return null;
  u.hostname=host;u.hash="";return u;
 }catch{return null;}
}
// Only inspect bounded meta tags. Do not run scripts or parse arbitrary HTML
// as a document, and never accept a base tag or a refresh instruction.
function unescapeAttribute(value:string):string{
 return value.replace(/&(?:amp|quot|apos|lt|gt|#\d{1,7}|#x[\da-f]{1,6});/gi,entity=>{
  const key=entity.slice(1,-1).toLowerCase();
  const named:Record<string,string>={amp:"&",quot:'"',apos:"'",lt:"<",gt:">"};
  if(named[key]!==undefined)return named[key];
  const n=key.startsWith("#x")?parseInt(key.slice(2),16):Number(key.slice(1));
  return Number.isInteger(n)&&n>0&&n<=0x10ffff&&!(n>=0xd800&&n<=0xdfff)?String.fromCodePoint(n):"";
 });
}
export function openGraphImage(html:string,page:string):URL|null{
 const head=html.slice(0,MAX_HTML).split(/<\/head\s*>|<body\b/i,1)[0]!.replace(/<!--[\s\S]*?(?:-->|$)|<(?:script|style)\b[^>]*>[\s\S]*?(?:<\/(?:script|style)\s*>|$)/gi,"");
 const found=new Map<string,string>();
 for(const match of head.matchAll(/<meta\b(?:[^"'<>]|"[^"<>]*"|'[^'<>]*')*>/gi)){
  const attrs=new Map<string,string>();
  for(const a of match[0].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g))if(!attrs.has(a[1].toLowerCase()))attrs.set(a[1].toLowerCase(),unescapeAttribute(a[2]??a[3]??a[4]??""));
  const name=(attrs.get("property")??attrs.get("name"))?.toLowerCase(),content=attrs.get("content");
  if(name&&content&&["og:image:secure_url","og:image","og:image:url","twitter:image"].includes(name)&&!found.has(name))found.set(name,content.trim());
 }
 for(const key of ["og:image:secure_url","og:image","og:image:url","twitter:image"]){
  const value=found.get(key);if(value){const url=publicPreviewUrl(value,page);if(url)return url;}
 }
 return null;
}
export function isPreviewRaster(bytes:Buffer):boolean{
 return bytes.length>=12&&(bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff||bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||bytes.toString("ascii",0,4)==="RIFF"&&bytes.toString("ascii",8,12)==="WEBP");
}
async function pinnedAddress(host:string,signal:AbortSignal):Promise<string>{
 signal.throwIfAborted();const resolver=new Resolver({timeout:1500,tries:1});
 const cancel=()=>resolver.cancel();signal.addEventListener("abort",cancel,{once:true});
 try{
  const addresses=await resolver.resolve4(host);signal.throwIfAborted();
  if(!addresses.length||addresses.length>32||addresses.some(ip=>!publicPreviewIpv4(ip)))throw Error("PREVIEW_ADDRESS_DENIED");
  return addresses[0]!;
 }finally{signal.removeEventListener("abort",cancel);}
}
type Download={url:string;bytes:Buffer}|{redirect:string};
async function download(url:URL,limit:number,kind:"html"|"image",signal:AbortSignal):Promise<Download>{
 const ip=await pinnedAddress(url.hostname,signal);
 // Connect to the reviewed IP itself; TLS still verifies the original host.
 // No cookies, credentials, proxy configuration or user headers cross here.
 return new Promise((resolve,reject)=>{
  const req=request({hostname:ip,servername:url.hostname,rejectUnauthorized:true,port:443,path:url.pathname+url.search,method:"GET",agent:false,signal,headers:{Host:url.hostname,"User-Agent":"ZoeBuildLinkPreview/1.0",Accept:kind==="html"?"text/html,application/xhtml+xml":"image/jpeg,image/png,image/webp","Accept-Encoding":"identity"}},res=>{
   res.on("error",reject);
   if([301,302,303,307,308].includes(res.statusCode??0)&&typeof res.headers.location==="string"){
    const redirect=res.headers.location;res.destroy();resolve({redirect});return;
   }
   const mime=(res.headers["content-type"]??"").split(";")[0].trim().toLowerCase(),length=res.headers["content-length"];
   if(res.statusCode!==200||res.headers["content-encoding"]&&res.headers["content-encoding"]!=="identity"||length!==undefined&&(!/^\d+$/.test(length)||Number(length)>limit)||!(kind==="html"?["text/html","application/xhtml+xml"].includes(mime):["image/jpeg","image/png","image/webp"].includes(mime))){res.destroy();reject(Error("PREVIEW_CONTENT_DENIED"));return;}
   let size=0;const chunks:Buffer[]=[];
   res.on("data",(chunk:Buffer)=>{size+=chunk.length;if(size>limit){res.destroy();reject(Error("PREVIEW_SIZE_DENIED"));}else chunks.push(chunk);});
   res.on("aborted",()=>reject(Error("PREVIEW_ABORTED")));
   res.on("end",()=>resolve({url:url.href,bytes:Buffer.concat(chunks)}));
  });req.on("error",reject);req.end();
 });
}
async function boundedDownload(value:string,limit:number,kind:"html"|"image",signal:AbortSignal){
 let next=publicPreviewUrl(value);
 for(let i=0;i<=MAX_REDIRECTS&&next;i++){
  const result=await download(next,limit,kind,signal);
  if("bytes" in result)return result;
  next=publicPreviewUrl(result.redirect,next.href);
 }
 throw Error("PREVIEW_REDIRECT_DENIED");
}
export async function fetchPublicSourceImage(source:string,signal:AbortSignal):Promise<Buffer|null>{
 try{
  const page=await boundedDownload(source,MAX_HTML,"html",signal),image=openGraphImage(page.bytes.toString("utf8"),page.url);
  if(!image)return null;
  const asset=await boundedDownload(image.href,MAX_IMAGE,"image",signal);
  return isPreviewRaster(asset.bytes)?asset.bytes:null;
 }catch{return null;}
}
