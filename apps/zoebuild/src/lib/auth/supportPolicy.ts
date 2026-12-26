export const SUPPORT_COOKIE="__Host-zoebuild-support";
export const SUPPORT_PATH_HEADER="x-zoebuild-support-path";
export const SUPPORT_METHOD_HEADER="x-zoebuild-support-method";

/** Positive route inventory: no Web identity, checkout, profile, OAuth,
 * delete-account, commerce credentials, connector or internal endpoints. */
export function supportRouteAllowed(method:string,path:string):boolean{
  const read=method==="GET"||method==="HEAD";
  if(!path.startsWith("/")||path.includes("\\")||path.includes("//")||/[\x00-\x20\x7f?#]/.test(path))return false;
  // Next emits percent-encoded dynamic route directory names in immutable chunks.
  // Allow only bracket encoding on read-only static scripts/styles; never decode API paths.
  if(path.includes("%")){
    if(!read||!path.startsWith("/_next/static/")||!/[.](?:js|css)$/.test(path))return false;
    const decoded=path.replace(/%5b/gi,"[").replace(/%5d/gi,"]");
    return decoded.slice("/_next/static/".length).split("/").every(segment=>
      segment!=="."&&segment!==".."&&
      /^(?:[A-Za-z0-9_@().-]+|\[(?:\.\.\.)?[A-Za-z0-9_-]+\]|\[\[\.\.\.[A-Za-z0-9_-]+\]\])$/.test(segment));
  }
  if(read&&(path==="/"||path==="/projects"||/^\/(en|fr|ht|es)(?:\/projects(?:\/[A-Za-z0-9_-]{1,128})?)?$/.test(path)||path.startsWith("/_next/")||/^\/(?:favicon\.ico|robots\.txt|[^/]+\.(?:png|svg|ico|woff2?))$/.test(path)))return true;
  if(method==="POST"&&["/api/auth/support/enter","/api/auth/support/exit","/api/auth/support/extend","/api/auth/handoff/renew"].includes(path))return true;
  if(read&&["/api/app-session","/api/billing/credits","/api/billing/resource-usage","/api/billing/native-storage"].includes(path))return true;
  if(path==="/api/build/preview-sessions")return method==="POST";
  if(path==="/api/build/projects")return read||method==="POST";
  if(path==="/api/build/projects/import"||path==="/api/build/plan")return method==="POST";
  const m=path.match(/^\/api\/build\/projects\/[A-Za-z0-9_-]{1,128}(?:\/(.*))?$/);
  if(!m)return false;
  const sub=m[1]??"";
  if(!sub)return read||method==="PATCH"; // delete is intentionally separate from support
  const allowed:Record<string,readonly string[]>={source:["PATCH"],"source-history":["GET","POST"],seo:["GET","PATCH"],"custom-domain":["GET","POST"],preparation:["GET"],"dependency-lock/bootstrap":["POST"],"apply-plan":["POST"],publish:["POST"],"publish/manage":["GET","POST"],view:["POST"],"database-status":["GET"],"database-browser":["GET","POST"]};
  if(Object.hasOwn(allowed,sub))return allowed[sub]!.includes(method);
  if(/^assistant\/(?:attempt-status|context|edit|history|submissions|tasks|verify-build)$/.test(sub))return read||method==="POST"||method==="PATCH";
  if(/^preview\/(?:start|development\/(?:start|progress)|operations\/[A-Za-z0-9_-]{1,128}(?:\/cancel)?|[A-Za-z0-9_-]{1,128}\/(?:cancel|sync|development\/(?:open|update|read-access|revoke-access|hmr-ticket|thumbnail)))$/.test(sub))return read||method==="POST"||method==="PATCH"||method==="DELETE";
  if(read&&/^preview\/[A-Za-z0-9_-]{1,128}\/content\/[A-Za-z0-9_-]{1,128}(?:\/[^%\\]*)?$/.test(sub))return true;
  if(/^thumbnail\/[0-9]+$/.test(sub))return read;
  // Saved-source export is a read operation transported as POST with a bounded
  // selection body. Reuse delegated identity, ownership and support audit.
  // Do not grant mutation methods or arbitrary descendants of this route.
  if(sub==="media/source/archive")return method==="POST";
  if(sub==="media/source")return read;
  if(/^media(?:\/(?:organization|archive|replacement|multipart|generate|video|[A-Za-z0-9_-]{1,128}(?:\/document-preview|\/variants\/[A-Za-z0-9_-]{1,128})?))?$/.test(sub))return read||["POST","PATCH","DELETE"].includes(method);
  return false;
}
