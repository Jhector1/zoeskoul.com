import { detachedNativeAvMime, ZOEBUILD_PREVIEW_TRANSPORT_LIMITS } from "@zoeskoul/build-executor-contracts";
const METHODS=new Set(["GET","HEAD","POST","PUT","PATCH","DELETE","OPTIONS"]);
const BODY_METHODS=new Set(["POST","PUT","PATCH","DELETE"]);
const PRINTABLE=/^[\x20-\x7e]*$/;
const MAX_BODY=ZOEBUILD_PREVIEW_TRANSPORT_LIMITS.requestBytes,MAX_RESPONSE=ZOEBUILD_PREVIEW_TRANSPORT_LIMITS.responseBytes;
const BROWSER_FETCH_SITES=new Set(["same-origin","same-site","cross-site","none"]);

export type NativeApplicationHttpRequest=Readonly<{
  operation:"native-application-http";path:string;method:"GET"|"HEAD"|"POST"|"PUT"|"PATCH"|"DELETE"|"OPTIONS";
  accept:string;contentType:string;cookie:string;range:string;host:string;origin:string;serverFn:boolean;bodyBase64:string;
  fetchSite?:"same-origin"|"same-site"|"cross-site"|"none";
}>;
export type NativeApplicationHttpReply=Readonly<{
  status:number;headers:Readonly<Record<string,string>>;bodyBase64:string;setCookies:readonly string[];
}>;
function printable(value:unknown,max:number):value is string{return typeof value==="string"&&value.length<=max&&PRINTABLE.test(value);}

export function normalizeNativeApplicationPath(value:unknown):string {
  if(typeof value!=="string"||value.length>4096||!value.startsWith("/")||value.startsWith("//")||
      value.includes("#")||/[\\\u0000-\u001f\u007f]/.test(value))throw new Error("NATIVE_APPLICATION_REQUEST_DENIED");
  const pathname=value.split("?",1)[0]!;
  if(/^\/\.well-known\/zoebuild(?:\/|$)/i.test(pathname)||/^\/_zoebuild(?:_internal)?(?:\/|$)/i.test(pathname))
    throw new Error("NATIVE_APPLICATION_REQUEST_DENIED");
  for(const raw of pathname.split("/")){
    if(!raw)continue;
    if(/%(?:2f|5c|00|0d|0a)/i.test(raw))throw new Error("NATIVE_APPLICATION_REQUEST_DENIED");
    let decoded:string;try{decoded=decodeURIComponent(raw);}catch{throw new Error("NATIVE_APPLICATION_REQUEST_DENIED");}
    if(decoded==="."||decoded===".."||decoded.includes("/")||decoded.includes("\\")||decoded.includes("%"))
      throw new Error("NATIVE_APPLICATION_REQUEST_DENIED");
  }
  const decodedPath=pathname.split("/").map(part=>decodeURIComponent(part)).join("/");
  if(/^\/\.well-known\/zoebuild(?:\/|$)/i.test(decodedPath)||/^\/_zoebuild(?:_internal)?(?:\/|$)/i.test(decodedPath))
    throw new Error("NATIVE_APPLICATION_REQUEST_DENIED");
  return value;
}

/** Preserve the browser's requested start offset, but bound each single
 * forward AV range to the existing private worker response budget. Do not
 * rewrite non-media, suffix or multipart requests or synthesize a Range for a
 * plain GET. The runtime remains responsible for status and Content-Range. */
function boundedNativeMediaRange(path:string,method:string,range:string):string {
  const pathname=path.split("?",1)[0]!;
  if(method!=="GET"||!detachedNativeAvMime("public"+pathname.split("/").map(decodeURIComponent).join("/")))return range;
  const match=/^bytes=(\d+)-(\d*)$/.exec(range);
  if(!match)return range;
  const start=Number(match[1]),end=match[2]?Number(match[2]):undefined;
  if(!Number.isSafeInteger(start)||end!==undefined&&(!Number.isSafeInteger(end)||end<start)||start>Number.MAX_SAFE_INTEGER-MAX_RESPONSE)
    throw new Error("NATIVE_APPLICATION_REQUEST_DENIED");
  const boundedEnd=start+MAX_RESPONSE-1;
  return end!==undefined&&end<=boundedEnd?range:`bytes=${start}-${boundedEnd}`;
}

export function parseNativeApplicationHttpRequest(value:unknown):NativeApplicationHttpRequest {
  if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("NATIVE_APPLICATION_REQUEST_DENIED");
  const row=value as Record<string,unknown>;
  if(Object.keys(row).filter(key=>key!=="fetchSite").sort().join(",")!=="accept,bodyBase64,contentType,cookie,host,method,operation,origin,path,range,serverFn"||
      "fetchSite" in row&&(typeof row.fetchSite!=="string"||!BROWSER_FETCH_SITES.has(row.fetchSite))||
      typeof row.serverFn!=="boolean"||row.operation!=="native-application-http"||typeof row.method!=="string"||!METHODS.has(row.method)||
      !printable(row.accept,256)||!printable(row.contentType,180)||!printable(row.cookie,8192)||!printable(row.range,180)||
      !printable(row.host,253)||!printable(row.origin,300)||!/^https:\/\/[a-z0-9.-]+$/.test(row.origin)||
      row.host!==new URL(row.origin).hostname||!printable(row.bodyBase64,Math.ceil(MAX_BODY/3)*4+4))
    throw new Error("NATIVE_APPLICATION_REQUEST_DENIED");
  const path=normalizeNativeApplicationPath(row.path);
  // Length bound above + canonical round trip below reject malformed input
  // without a repeated-group regex that exhausts the stack on multi-MiB data.
  const body=Buffer.from(row.bodyBase64,"base64");
  if(body.length>MAX_BODY||body.toString("base64")!==row.bodyBase64||
      (!BODY_METHODS.has(row.method)&&body.length!==0)||
      row.range!==""&&!/^bytes=\d*-\d*(?:,\d*-\d*){0,3}$/.test(row.range)||
      row.contentType!==""&&!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+(?:\s*;\s*[A-Za-z0-9_-]+=(?:[A-Za-z0-9_.:+-]+|"[^"]{0,120}"))*$/.test(row.contentType))
    throw new Error("NATIVE_APPLICATION_REQUEST_DENIED");
  return Object.freeze({...row,path,range:boundedNativeMediaRange(path,row.method,row.range)} as NativeApplicationHttpRequest);
}

export function parseNativeApplicationHttpReply(value:unknown,method:NativeApplicationHttpRequest["method"]="GET"):NativeApplicationHttpReply {
  if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("NATIVE_APPLICATION_RESPONSE_DENIED");
  const row=value as Record<string,unknown>;
  if(Object.keys(row).sort().join(",")!=="bodyBase64,headers,id,setCookies,status"||
      typeof row.status!=="number"||!Number.isInteger(row.status)||row.status<200||row.status>599||
      !printable(row.bodyBase64,Math.ceil(MAX_RESPONSE/3)*4+4)||
      !Array.isArray(row.setCookies)||row.setCookies.length>16||!row.setCookies.every(v=>printable(v,4096)&&v.length>0)||
      !row.headers||typeof row.headers!=="object"||Array.isArray(row.headers))throw new Error("NATIVE_APPLICATION_RESPONSE_DENIED");
  // Length bound above + canonical round trip below reject malformed input
  // without a repeated-group regex that exhausts the stack on multi-MiB data.
  const body=Buffer.from(row.bodyBase64,"base64");
  if(body.length>MAX_RESPONSE||body.toString("base64")!==row.bodyBase64)throw new Error("NATIVE_APPLICATION_RESPONSE_DENIED");
  const headers={...row.headers} as Record<string,unknown>;
  const allowed=new Set(["content-type","content-length","location","content-range","accept-ranges","etag","last-modified","content-disposition","x-tss-serialized","x-tss-raw"]);
  if(Object.entries(headers).some(([key,item])=>!allowed.has(key)||!printable(item,4096)))throw new Error("NATIVE_APPLICATION_RESPONSE_DENIED");
  // The worker carries representation length only for AV GET/HEAD. Validate
  // it against the actual bytes (or the range span for HEAD), never against a
  // client-supplied header. Do not forward a length for transformed HTML.
  const media=(method==="GET"||method==="HEAD")&&(row.status===200||row.status===206)&&
    typeof headers["content-type"]==="string"&&/^(audio|video)\//i.test(headers["content-type"]);
  const length=headers["content-length"];
  if(length!==undefined&&(!media||typeof length!=="string"||!/^\d{1,16}$/.test(length)||!Number.isSafeInteger(Number(length))))
    throw new Error("NATIVE_APPLICATION_RESPONSE_DENIED");
  if(media){
    if(method==="HEAD"&&body.length!==0||method==="GET"&&length!==undefined&&Number(length)!==body.length)
      throw new Error("NATIVE_APPLICATION_RESPONSE_DENIED");
    if(row.status===206){
      const range=typeof headers["content-range"]==="string"&&/^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(headers["content-range"]);
      if(!range)throw new Error("NATIVE_APPLICATION_RESPONSE_DENIED");
      const start=Number(range[1]),end=Number(range[2]),total=range[3]==="*"?undefined:Number(range[3]);
      const span=end-start+1;
      if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||!Number.isSafeInteger(span)||span<1||
          total!==undefined&&(!Number.isSafeInteger(total)||end>=total)||
          length!==undefined&&Number(length)!==span||method==="GET"&&body.length!==span)
        throw new Error("NATIVE_APPLICATION_RESPONSE_DENIED");
      // HEAD range metadata may describe a body larger than the transport
      // budget; it carries no bytes. For GET the existing byte cap still holds.
      headers["content-length"]=String(span);
    }else if(method==="GET")headers["content-length"]=String(body.length);
  }
  const location=headers.location;
  if(row.status>=300&&row.status<400&&row.status!==304&&(!printable(location,4096)||!location))
    throw new Error("NATIVE_APPLICATION_RESPONSE_DENIED");
  return {status:row.status,headers:headers as Record<string,string>,bodyBase64:row.bodyBase64,setCookies:row.setCookies as string[]};
}
