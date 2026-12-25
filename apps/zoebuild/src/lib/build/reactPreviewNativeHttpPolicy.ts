import {readBoundedRequestBody} from "../commerce/readBoundedRequestBody";

/** Browser-facing native preview policy. No database or runtime dependencies. */
export function nativeMutationOriginAllowed(method:string,origin:string|null,applicationOrigin:string):boolean {
  if(method==="GET"||method==="HEAD")return origin===null||origin===applicationOrigin;
  return origin===applicationOrigin;
}

/** Embedded cookies must work with third-party cookies blocked. Preserve path,
 * expiry, HttpOnly and other attributes; never accept a wider Domain. The
 * gateway independently enforces same-origin requests before forwarding. */
export function nativeApplicationSetCookie(value:string):string {
  if(typeof value!=="string"||value.length>4096||/[\r\n\u0000-\u001f\u007f]/.test(value))throw new Error("NATIVE_PREVIEW_COOKIE_DENIED");
  const parts=value.split(";").map(part=>part.trim());
  const first=parts[0]??"",separator=first.indexOf("=");
  if(separator<1||!/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/.test(first.slice(0,separator)))throw new Error("NATIVE_PREVIEW_COOKIE_DENIED");
  const name=first.slice(0,separator).toLowerCase();
  if(name.startsWith("__host-zoebuild-")||name.startsWith("__secure-zoebuild-")||
      parts.slice(1).some(part=>/^domain(?:\s*=|$)/i.test(part)))throw new Error("NATIVE_PREVIEW_COOKIE_DENIED");
  const attributes=parts.slice(1).filter(part=>part&&!/^(?:secure|partitioned|samesite)(?:\s*=|$)/i.test(part));
  return [first,...attributes,"Secure","SameSite=None","Partitioned"].join("; ");
}

export function nativePreviewRedirect(value:string,applicationOrigin:string,requestPath:string):string {
  if(typeof value!=="string"||!value||value.length>4096||/[\\\u0000-\u0020\u007f]/.test(value))throw new Error("NATIVE_PREVIEW_REDIRECT_DENIED");
  const target=new URL(value,new URL(requestPath,applicationOrigin));
  if(target.origin!==applicationOrigin||target.username||target.password||target.pathname.startsWith("//")||
      /^\/\.well-known\/zoebuild(?:\/|$)/i.test(target.pathname)||/^\/_zoebuild(?:_internal)?(?:\/|$)/i.test(target.pathname))
    throw new Error("NATIVE_PREVIEW_REDIRECT_DENIED");
  return target.pathname+target.search+target.hash;
}

export function nativeResponseHasBody(method:string,status:number):boolean {
  return method!=="HEAD"&&status!==204&&status!==205&&status!==304;
}

export async function readBoundedNativeBody(request:Request,max:number,signal:AbortSignal=request.signal):Promise<Uint8Array> {
  const length=request.headers.get("content-length");
  if(length!==null&&(!/^\d+$/.test(length)||Number(length)>max))throw new Error("NATIVE_PREVIEW_BODY_DENIED");
  const result=await readBoundedRequestBody(request,max,{signal});
  if(result===null)throw new Error("NATIVE_PREVIEW_BODY_DENIED");
  return result;
}
