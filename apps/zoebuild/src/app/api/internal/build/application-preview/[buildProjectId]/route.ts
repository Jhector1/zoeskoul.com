import {assertNativePreviewIngressHeaders,resolveNativePreviewOriginConfig} from "@/lib/build/reactPreviewApplicationOrigin";
import {admitNativePreviewApplication,isNativePreviewAdmissionPath,serveNativePreviewApplication} from "@/lib/build/reactPreviewApplicationGateway";
export const runtime="nodejs";export const dynamic="force-dynamic";

async function handle(request:Request,context:{params:Promise<{buildProjectId:string}>}){
  try{
    const config=resolveNativePreviewOriginConfig();
    const ingress=assertNativePreviewIngressHeaders({host:request.headers.get("host"),forwardedHost:request.headers.get("x-forwarded-host"),
      forwardedProto:request.headers.get("x-forwarded-proto")},config);
    const {buildProjectId}=await context.params;
    const pathname=request.headers.get("x-zoebuild-native-preview-path");
    const search=request.headers.get("x-zoebuild-native-preview-search");
    if(ingress.kind!=="preview"||ingress.buildProjectId!==buildProjectId||
        request.headers.get("x-zoebuild-native-preview-project")!==buildProjectId||!pathname||search===null)
      return new Response("Not found.",{status:404,headers:{"Cache-Control":"no-store"}});
    const host=request.headers.get("host")!;
    return isNativePreviewAdmissionPath(pathname)
      ? admitNativePreviewApplication(request,buildProjectId,host)
      : serveNativePreviewApplication(request,buildProjectId,host,pathname,search);
  }catch{return new Response("Not found.",{status:404,headers:{"Cache-Control":"no-store"}});}
}
export const GET=handle;export const HEAD=handle;export const POST=handle;export const PUT=handle;
export const PATCH=handle;export const DELETE=handle;export const OPTIONS=handle;
