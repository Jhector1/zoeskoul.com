import {NextRequest,NextResponse} from "next/server";
import {zoeDevBuildMutationBlocked} from "@/lib/build/zoeDevAdmission";
import {assertNativePreviewIngressHeaders,isNativePreviewPrivateAuthority,resolveNativePreviewOriginConfig} from "@/lib/build/reactPreviewApplicationOrigin";

export function proxy(request:NextRequest){
  let classification:ReturnType<typeof assertNativePreviewIngressHeaders>;
  let config:ReturnType<typeof resolveNativePreviewOriginConfig>;
  try{
    config=resolveNativePreviewOriginConfig();
    if(isNativePreviewPrivateAuthority({host:request.headers.get("host"),forwardedHost:request.headers.get("x-forwarded-host"),
      forwardedProto:request.headers.get("x-forwarded-proto"),pathname:request.nextUrl.pathname,method:request.method},config)){
      return NextResponse.next();
    }
    classification=assertNativePreviewIngressHeaders({host:request.headers.get("host"),
      forwardedHost:request.headers.get("x-forwarded-host"),forwardedProto:request.headers.get("x-forwarded-proto")},config);
  }catch{return new NextResponse("Misdirected request.",{status:421,headers:{"Cache-Control":"no-store"}});}
  if(classification.kind==="editor"){
    if(zoeDevBuildMutationBlocked(request.method,request.nextUrl.pathname))
      return NextResponse.json({ok:false,code:"BUILD_DEV_INFRA_NOT_READY",message:"Development infrastructure is being verified. Retry after readiness."},{status:503,headers:{"Cache-Control":"no-store","Retry-After":"10"}});
    const response=NextResponse.next();
    response.headers.set("Referrer-Policy","strict-origin-when-cross-origin");
    response.headers.set("Content-Security-Policy",`frame-src 'self' https://*.${config.previewDomain}; frame-ancestors 'none'; object-src 'none'; base-uri 'self'`);
    return response;
  }
  const headers=new Headers(request.headers);
  // Caddy supplies the original target. Next's rewrite can reserialize bare
  // query flags (for example Vite's ?url&import) as empty-valued parameters.
  const originalTarget=request.headers.get("x-zoebuild-original-target")??
    request.nextUrl.pathname+request.nextUrl.search;
  const queryOffset=originalTarget.indexOf("?");
  const originalPath=queryOffset<0?originalTarget:originalTarget.slice(0,queryOffset);
  const originalSearch=queryOffset<0?"":originalTarget.slice(queryOffset);
  if(originalTarget.length>4096||!originalPath.startsWith("/")||originalPath.startsWith("//")||/[#\r\n\\]/.test(originalTarget))
    return new NextResponse("Invalid request target.",{status:400,headers:{"Cache-Control":"no-store"}});
  headers.set("x-zoebuild-native-preview-path",originalPath);
  headers.set("x-zoebuild-native-preview-search",originalSearch);
  headers.set("x-zoebuild-native-preview-project",classification.buildProjectId);
  const target=new URL(`/api/internal/build/application-preview/${encodeURIComponent(classification.buildProjectId)}`,request.url);
  return NextResponse.rewrite(target,{request:{headers}});
}

export const config={matcher:["/:path*"]};
