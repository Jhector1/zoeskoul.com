import {NextRequest,NextResponse} from "next/server";
import {zoeDevBuildMutationBlocked} from "@/lib/build/zoeDevAdmission";
import {assertNativePreviewIngressHeaders,isNativePreviewEditorIngress,isNativePreviewPrivateAuthority,
  resolveNativePreviewEditorConfig,resolveNativePreviewOriginConfig,tryResolveNativePreviewOriginConfig} from "@/lib/build/reactPreviewApplicationOrigin";

export function proxy(request:NextRequest){
  const ingress={host:request.headers.get("host"),forwardedHost:request.headers.get("x-forwarded-host"),
    forwardedProto:request.headers.get("x-forwarded-proto")};
  let editorConfig:ReturnType<typeof resolveNativePreviewEditorConfig>;
  try{
    editorConfig=resolveNativePreviewEditorConfig();
    if(isNativePreviewPrivateAuthority({...ingress,pathname:request.nextUrl.pathname,method:request.method},editorConfig)){
      return NextResponse.next();
    }
  }catch{return new NextResponse("Misdirected request.",{status:421,headers:{"Cache-Control":"no-store"}});}
  let editor=false;
  try{editor=isNativePreviewEditorIngress(ingress,editorConfig);}
  catch{return new NextResponse("Misdirected request.",{status:421,headers:{"Cache-Control":"no-store"}});}
  if(editor){
    if(zoeDevBuildMutationBlocked(request.method,request.nextUrl.pathname))
      return NextResponse.json({ok:false,code:"BUILD_DEV_INFRA_NOT_READY",message:"Development infrastructure is being verified. Retry after readiness."},{status:503,headers:{"Cache-Control":"no-store","Retry-After":"10"}});
    const config=tryResolveNativePreviewOriginConfig();
    const response=NextResponse.next();
    response.headers.set("Referrer-Policy","strict-origin-when-cross-origin");
    response.headers.set("Content-Security-Policy",`${config?`frame-src 'self' https://*.${config.previewDomain}`:"frame-src 'none'"}; frame-ancestors 'none'; object-src 'none'; base-uri 'self'`);
    return response;
  }
  let config:ReturnType<typeof resolveNativePreviewOriginConfig>;
  let classification:ReturnType<typeof assertNativePreviewIngressHeaders>;
  try{config=resolveNativePreviewOriginConfig();classification=assertNativePreviewIngressHeaders(ingress,config);}
  catch{return new NextResponse("Misdirected request.",{status:421,headers:{"Cache-Control":"no-store"}});}
  if(classification.kind!=="preview")return new NextResponse("Misdirected request.",{status:421,headers:{"Cache-Control":"no-store"}});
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
