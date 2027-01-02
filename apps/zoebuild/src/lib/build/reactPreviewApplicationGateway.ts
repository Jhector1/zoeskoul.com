import {mailApplicationGateway} from "@zoeskoul/app-config/mail";
import {applicationMailPath} from "@zoeskoul/platform-server/mail/sdk";
import {isWorkingPreviewCursor} from "@zoeskoul/build-executor-contracts";
import "server-only";
import { isPublicMediaQuery, detachedNativeAvMime, ZOEBUILD_PREVIEW_TRANSPORT_LIMITS, ZOEBUILD_TIMING } from "@zoeskoul/build-executor-contracts";
import {NATIVE_PREVIEW_COMMERCE_PATH} from "@/lib/commerce/nativePreviewCommerceContract";
import {requireOwnedReactPreviewHead,ReactPreviewRequestError} from "./reactPreviewServer";
import {requireRunnerActorKey} from "@/lib/server/runnerActorKey";
import {RunnerHttpError} from "@zoeskoul/platform-server/server/runnerClient";
import {proxyNativeDevelopmentApplicationAtRunner} from "./reactPreviewRunnerClient";
import {DurablePreviewGrantError,checkDurablePreviewGrant,lookupDurablePreviewGrant,revokeDurablePreviewGrantToken,touchDurablePreviewGrant} from "./reactPreviewDevelopmentDurableGrant";
import {applicationCookieHeader,consumeNativePreviewAdmissionChallenge,NATIVE_PREVIEW_ADMISSION_PATH,
  nativePreviewSessionSetCookie,readNativePreviewSessionCookie} from "./reactPreviewApplicationAdmission";
import {nativePreviewApplicationOrigin,resolveNativePreviewOriginConfig} from "./reactPreviewApplicationOrigin";
import {injectNativeIframeHmrBootstrap} from "./reactPreviewDevelopmentNativeIframeHmr";

import {nativeMutationOriginAllowed,nativeApplicationSetCookie,nativePreviewRedirect,nativeResponseHasBody,readBoundedNativeBody} from "./reactPreviewNativeHttpPolicy";

import {NATIVE_PREVIEW_HEALTH_PATH} from "./reactPreviewExternalNavigationProtocol";
import {createZoeBuildRequestBudget,ZoeBuildRequestBudgetError} from "./zoebuildRequestBudget";
import {previewServerTimingHeader} from "./previewPerformance";

const MAX_BODY=ZOEBUILD_PREVIEW_TRANSPORT_LIMITS.requestBytes;
const METHODS=new Set(["GET","HEAD","POST","PUT","PATCH","DELETE","OPTIONS"]);
const BROWSER_FETCH_SITES=new Set(["same-origin","same-site","cross-site","none"]);

export function normalizeNativePreviewRequestTarget(pathname:string,search:string):string {
  if(typeof pathname!=="string"||typeof search!=="string"||pathname.length+search.length>4096||
      !pathname.startsWith("/")||pathname.startsWith("//")||!/^\?(?:[^#\r\n\\]*)$/.test(search)&&search!==""||
      /[\r\n\\\u0000-\u001f\u007f]/.test(pathname))throw new Error("NATIVE_PREVIEW_REQUEST_DENIED");
  for(const part of pathname.split("/")){
    if(!part)continue;
    if(/%(?:2f|5c|00|0d|0a)/i.test(part))throw new Error("NATIVE_PREVIEW_REQUEST_DENIED");
    let decoded:string;try{decoded=decodeURIComponent(part);}catch{throw new Error("NATIVE_PREVIEW_REQUEST_DENIED");}
    if(decoded==="."||decoded===".."||decoded.includes("/")||decoded.includes("\\")||decoded.includes("%"))
      throw new Error("NATIVE_PREVIEW_REQUEST_DENIED");
  }
  const decodedPath=pathname.split("/").map(part=>decodeURIComponent(part)).join("/");
  if(/^\/\.well-known\/zoebuild(?:\/|$)/i.test(decodedPath)||/^\/_zoebuild(?:_internal)?(?:\/|$)/i.test(decodedPath))
    throw new Error("NATIVE_PREVIEW_REQUEST_DENIED");
  return pathname+search;
}

async function exactProject(input:Readonly<{userId:string;buildProjectId:string;previewId:string;sourceVersion:number}>) {
  const project=await requireOwnedReactPreviewHead({...(isWorkingPreviewCursor(input.sourceVersion)?{working:{previewId:input.previewId,cursor:input.sourceVersion}}:{}),access:{userId:input.userId,entitlements:[]},buildProjectId:input.buildProjectId});
  if(project.sourceVersion!==input.sourceVersion)throw new ReactPreviewRequestError("BUILD_PREVIEW_SOURCE_CONFLICT","Preview source is stale.",409);
}

export async function admitNativePreviewApplication(request:Request,buildProjectId:string,host:string):Promise<Response> {
  const requestId=crypto.randomUUID();
  const budget=createZoeBuildRequestBudget(request.signal,ZOEBUILD_TIMING.nativeHttp.webMs);
  const config=resolveNativePreviewOriginConfig();
  if(request.method!=="POST"||request.headers.get("origin")!==config.editorOrigin||
      request.headers.get("content-type")?.split(";",1)[0].trim().toLowerCase()!=="application/x-www-form-urlencoded")
    return new Response("Preview admission denied.",{status:403,headers:{"Cache-Control":"no-store"}});
  let raw:string;
  try{raw=new TextDecoder("utf-8",{fatal:true}).decode(await readBoundedNativeBody(request,256,budget.signal));}
  catch{return new Response("Preview admission denied.",{status:budget.signal.aborted?budget.failure().status:400,headers:{"Cache-Control":"no-store"}});}
  const form=new URLSearchParams(raw);
  if([...form.keys()].join(",")!=="challenge")return new Response("Preview admission denied.",{status:400,headers:{"Cache-Control":"no-store"}});
  let consumed:Awaited<ReturnType<typeof consumeNativePreviewAdmissionChallenge>>|null=null;
  try{
    budget.assert();
    consumed=await consumeNativePreviewAdmissionChallenge({token:form.get("challenge")??"",applicationHost:host,
      editorOrigin:config.editorOrigin,buildProjectId});
    budget.assert();
    const admitted=consumed;
    await budget.wait(()=>exactProject(admitted.identity));
    const actorKey=await budget.wait(()=>requireRunnerActorKey(admitted.identity.userId));
    const probe=await proxyNativeDevelopmentApplicationAtRunner({actorKey,previewId:consumed.identity.previewId,
      buildProjectId,sourceVersion:consumed.identity.sourceVersion,requestId,signal:budget.signal,
      remainingRunnerMs:budget.remaining()-ZOEBUILD_TIMING.nativeHttp.webGraceMs,request:{operation:"native-application-http",path:"/",method:"HEAD",
        accept:"text/html",contentType:"",cookie:"",range:"",host,origin:nativePreviewApplicationOrigin(buildProjectId,config),serverFn:false,bodyBase64:""}});
    budget.assert();
    if(probe.sourceVersion!==consumed.identity.sourceVersion||probe.response.status<200||probe.response.status>=400)throw new Error("Preview unavailable.");
    const headers=new Headers({"Cache-Control":"no-store","Location":consumed.identity.requestedPath,
      "Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"});
    headers.append("Set-Cookie",nativePreviewSessionSetCookie(consumed.sessionToken));
    return new Response(null,{status:303,headers});
  }catch(error){
    // A consumed challenge is never replayed. Revoke the grant even when
    // cancellation arrives after the transaction has committed.
    if(consumed)await revokeDurablePreviewGrantToken(consumed.sessionToken).catch(()=>undefined);
    const status=error instanceof ZoeBuildRequestBudgetError?error.status:budget.signal.aborted?budget.failure().status:403;
    return new Response("Preview admission denied.",{status,headers:{"Cache-Control":"no-store","X-Request-Id":requestId}});
  }
}

export async function serveNativePreviewApplication(request:Request,buildProjectId:string,host:string,pathname:string,search:string):Promise<Response> {
  const requestId=crypto.randomUUID();
  const gatewayStarted=performance.now();
  let budget=createZoeBuildRequestBudget(request.signal,ZOEBUILD_TIMING.nativeHttp.webMs);
  const healthProbe=pathname===NATIVE_PREVIEW_HEALTH_PATH;
  // Fixed diagnostic vocabulary: no token, project identity, URL, raw header
  // or exception text. Do not conflate a failed authority lookup with denial.
  function healthFailure(status:number,stage:"origin"|"shape"|"cookie"|"grant-denied"|"grant-unavailable"|"project-denied"|"project-unavailable"|"grant-check-denied"|"grant-check-unavailable"|"runner-health"|"deadline") {
    console.warn("[ZOE-NATIVE-HEALTH-FAILURE]",{requestId,stage,status,elapsedMs:Math.round(performance.now()-gatewayStarted)});
    return new Response(null,{status,headers:{"Cache-Control":"no-store","X-Request-Id":requestId}});
  }
  // Ordinary document/asset requests must not misclassify an infrastructure
  // outage as an authorization denial. Keep the same generic public text.
  function authorityFailure(error:unknown,kind:"grant"|"project"|"grant-check") {
    const budgetError=error instanceof ZoeBuildRequestBudgetError?error:budget.signal.aborted?budget.failure():null;
    const denied=kind==="project"?error instanceof ReactPreviewRequestError&&error.status>=400&&error.status<500:error instanceof DurablePreviewGrantError;
    const status=budgetError?.status??(denied?(kind==="project"?404:403):503);
    const stage=budgetError?"deadline":kind==="grant"?(denied?"grant-denied":"grant-unavailable"):
      kind==="project"?(denied?"project-denied":"project-unavailable"):(denied?"grant-check-denied":"grant-check-unavailable");
    if(healthProbe)return healthFailure(status,stage);
    console.warn("[ZOE-NATIVE-AUTHORITY-FAILURE]",{requestId,stage,status,elapsedMs:Math.round(performance.now()-gatewayStarted)});
    return new Response("Preview unavailable.",{status,headers:{"Cache-Control":"no-store","X-Request-Id":requestId}});
  }
  if(!METHODS.has(request.method))return new Response(null,{status:405,headers:{Allow:[...METHODS].join(", ")}});
  const config=resolveNativePreviewOriginConfig(),applicationOrigin=nativePreviewApplicationOrigin(buildProjectId,config);
  const fetchSite=request.headers.get("sec-fetch-site");
  if(!nativeMutationOriginAllowed(request.method,request.headers.get("origin"),applicationOrigin)||
      fetchSite!==null&&!BROWSER_FETCH_SITES.has(fetchSite))
    return healthProbe?healthFailure(403,"origin"):new Response("Preview request origin denied.",{status:403,headers:{"Cache-Control":"no-store"}});
  if(healthProbe&&(request.method!=="HEAD"||search!==""||fetchSite!=="same-origin"))return healthFailure(403,"shape");
  const token=readNativePreviewSessionCookie(request.headers.get("cookie"));
  if(!token)return healthProbe?healthFailure(401,"cookie"):new Response("Preview access required.",{status:401,headers:{"Cache-Control":"no-store"}});
  let grant:Awaited<ReturnType<typeof lookupDurablePreviewGrant>>;
  try{grant=await budget.wait(()=>lookupDurablePreviewGrant(token));}catch(error){return authorityFailure(error,"grant");}
  if(!grant||grant.buildProjectId!==buildProjectId)return healthProbe?healthFailure(403,"grant-denied"):new Response("Preview access denied.",{status:403,headers:{"Cache-Control":"no-store"}});
  const working=isWorkingPreviewCursor(grant.sourceVersionFloor)
    ?{working:{previewId:grant.previewId,cursor:grant.sourceVersionFloor,floor:true}}:{};
  let project:Awaited<ReturnType<typeof requireOwnedReactPreviewHead>>;
  try{project=await budget.wait(()=>requireOwnedReactPreviewHead({...working,access:{userId:grant.userId,entitlements:[]},buildProjectId,...(pathname===NATIVE_PREVIEW_COMMERCE_PATH?{shopifyPreview:true as const}:{})}));}catch(error){return authorityFailure(error,"project");}
  if(!project||project.sourceVersion<grant.sourceVersionFloor)return healthProbe?healthFailure(404,"project-denied"):new Response("Preview unavailable.",{status:404,headers:{"Cache-Control":"no-store"}});
  const identity={userId:grant.userId,buildProjectId,previewId:grant.previewId,sourceVersion:project.sourceVersion};
  try{await budget.wait(()=>checkDurablePreviewGrant(token,identity));}catch(error){return authorityFailure(error,"grant-check");}
  let path:string,bodyBase64="";
  let failureStage="request-target";
  let runnerStatus:number|null=null;
  let mediaResponse:Response|undefined;
  const started=performance.now();
  const authorizationMs=started-gatewayStarted;
  try{
    if(pathname===applicationMailPath&&search===""){
      if(process.env.ZOEMAIL_DIRECTORY_ENABLED!=="1" && !mailApplicationGateway(process.env,buildProjectId))return new Response(null,{status:403,headers:{"Cache-Control":"no-store"}});
      const {previewMail}=await import("./applicationMail");
      return previewMail(request,buildProjectId,grant.userId,async()=>{await exactProject(identity);await checkDurablePreviewGrant(token,identity);budget.assert();});
    }
    if(pathname===NATIVE_PREVIEW_COMMERCE_PATH){
      if(search!==""||!project.commerceEnabled)return new Response("Not found.",{status:404,headers:{"Cache-Control":"no-store"}});
      const {serveNativePreviewCommerce}=await import("@/lib/commerce/nativePreviewCommerce");
      const {prepareNativeCheckoutReceipt}=await import("@/lib/commerce/nativePreviewCheckoutReceipt");
      const recheck=async(preflight:boolean)=>{
        const readHead=()=>requireOwnedReactPreviewHead({...working,access:{userId:grant.userId,entitlements:[]},buildProjectId,shopifyPreview:true});
        const head=preflight?await budget.wait(readHead):await readHead();
        if(!head.commerceEnabled||head.sourceVersion!==identity.sourceVersion)throw new Error("stale");
        const check=()=>checkDurablePreviewGrant(token,identity);
        if(preflight)await budget.wait(check);else await check();
      };
      return serveNativePreviewCommerce({request,buildProjectId,userId:grant.userId,applicationOrigin,admissionBudget:budget,
        prepareCheckoutNavigation:intent=>prepareNativeCheckoutReceipt({...identity,applicationOrigin,grantToken:token,intent}),
        verify:async()=>{
          const actorKey=await budget.wait(()=>requireRunnerActorKey(grant.userId));
          const probe=await proxyNativeDevelopmentApplicationAtRunner({actorKey,previewId:grant.previewId,buildProjectId,
            sourceVersion:identity.sourceVersion,signal:budget.signal,requestId,
            remainingRunnerMs:budget.remaining()-ZOEBUILD_TIMING.nativeHttp.webGraceMs,request:{operation:"native-application-http",path:"/",method:"HEAD",accept:"text/html",contentType:"",cookie:"",range:"",host,origin:applicationOrigin,serverFn:false,bodyBase64:""}});
          if(probe.sourceVersion!==identity.sourceVersion||probe.response.status<200||probe.response.status>=400)throw new Error("stale");
          await recheck(true);
          budget.assert();
        // Provider operations have their own execution contract. Never race a
        // dispatched provider mutation or skip its existing response fence.
        },complete:async()=>{await recheck(false);await touchDurablePreviewGrant(token,identity);}});
    }
    path=healthProbe?"/":normalizeNativePreviewRequestTarget(pathname,search);
    failureStage="request-body";
    if(!["GET","HEAD","OPTIONS"].includes(request.method)){
      const body=Buffer.from(await readBoundedNativeBody(request,MAX_BODY,budget.signal));
      bodyBase64=body.toString("base64");
    }
    failureStage="actor";
    const actorKey=await budget.wait(()=>requireRunnerActorKey(grant.userId));
    // A full AV GET must not be rewritten into an unsolicited partial response.
    // Use the existing verified source stream only for exact saved public media;
    // explicit ranges and Vite transform queries stay native.
    failureStage="media-selection";
    const publicPath=request.method==="GET"&&isPublicMediaQuery(search)&&!request.headers.has("range")&&
      request.headers.get("x-tsr-serverfn")!=="true"?"public"+pathname.split("/").map(decodeURIComponent).join("/"):"";
    const mediaModule=detachedNativeAvMime(publicPath)?await import("./nativePreviewManagedMedia"):null;
    const media=mediaModule?await budget.wait(async()=>{
      const scope={ownerId:grant.userId,buildProjectId};
      if(!isWorkingPreviewCursor(identity.sourceVersion))return mediaModule.resolveLargeNativePreviewMedia(scope,identity.sourceVersion,publicPath);
      const {workingLargeAsset}=await import("./zoeWorkingPreview");
      const pinned=await workingLargeAsset({userId:grant.userId,buildProjectId},grant.previewId,identity.sourceVersion,publicPath);
      if(!pinned)return null;
      const saved=await mediaModule.resolveLargeNativePreviewMedia(scope,pinned.baseVersion,publicPath);
      return saved&&saved.binding.byteLength===pinned.sizeBytes&&"sha256:"+saved.binding.sha256===pinned.checksum?saved:null;
    }):null;
    failureStage="runner-fetch";
    const runnerStarted=performance.now();
    const fetchNative=(method:string)=>proxyNativeDevelopmentApplicationAtRunner({actorKey,previewId:grant.previewId,buildProjectId,
      sourceVersion:project.sourceVersion,signal:budget.signal,requestId,
      remainingRunnerMs:budget.remaining()-ZOEBUILD_TIMING.nativeHttp.webGraceMs,request:{operation:"native-application-http",path,method,
        accept:(request.headers.get("accept")??"*/*").slice(0,256),contentType:(request.headers.get("content-type")??"").slice(0,180),
        cookie:healthProbe?"":applicationCookieHeader(request.headers.get("cookie")),range:(request.headers.get("range")??"").slice(0,180),
        host,origin:applicationOrigin,serverFn:!healthProbe&&request.headers.get("x-tsr-serverfn")==="true",bodyBase64,
        ...(fetchSite===null?{}:{fetchSite})}});
    if(media&&mediaModule){
      const head=await fetchNative("HEAD");
      failureStage="runner-revision";
      budget.assert();
      if(head.sourceVersion!==identity.sourceVersion)throw new Error("stale");
      if(mediaModule.matchesNativePreviewMediaHead(media,head.response)){
        failureStage="saved-head";
        await budget.wait(()=>exactProject(identity));
        await budget.wait(()=>checkDurablePreviewGrant(token,identity));
        failureStage="media-stream";
        // The independently bounded large-object delivery lane starts only
        // after the native route and authorization are verified. It covers
        // the rate-limit wait, R2 verification, final fences and delivery.
        budget.assert();
        budget=createZoeBuildRequestBudget(request.signal,ZOEBUILD_TIMING.storage.sourceMediaDeadlineMs);
        mediaResponse=await mediaModule.streamNativePreviewManagedMedia(request,media,requestId,budget);
        // The stream first verifies the complete immutable object. Recheck the
        // saved head and durable grant before exposing any of its spooled bytes.
        failureStage="saved-head";
        await budget.wait(()=>exactProject(identity));
        failureStage="grant-touch";
        await budget.wait(()=>touchDurablePreviewGrant(token,identity));
        budget.assert();
        return mediaResponse;
      }
    }
    failureStage="runner-fetch";
    const result=await fetchNative(request.method);
    budget.assert();
    const runnerMs=performance.now()-runnerStarted;
    const recheckStarted=performance.now();
    failureStage="runner-revision";
    if(result.sourceVersion!==project.sourceVersion)throw new Error("stale");
    failureStage="saved-head";
    const after=await budget.wait(()=>requireOwnedReactPreviewHead({...working,access:{userId:grant.userId,entitlements:[]},buildProjectId}));
    if(after.sourceVersion!==project.sourceVersion)throw new Error("stale");
    if(healthProbe&&(result.response.status<200||result.response.status>=400))return healthFailure(503,"runner-health");
    failureStage="grant-touch";
    await budget.wait(()=>touchDurablePreviewGrant(token,identity));
    if(healthProbe)return new Response(null,{status:204,headers:{"Cache-Control":"no-store","X-ZoeBuild-Preview-Version":String(identity.sourceVersion),"X-Request-Id":requestId}});
    const recheckMs=performance.now()-recheckStarted;
    failureStage="response-headers";
    const headers=new Headers({"Cache-Control":"private, no-store","Referrer-Policy":"same-origin",
      "X-Content-Type-Options":"nosniff","Cross-Origin-Resource-Policy":"same-origin"});
    for(const [name,value] of Object.entries(result.response.headers)){
      if(name==="location")headers.set("Location",nativePreviewRedirect(value,applicationOrigin,path));
      else headers.set(name,value);
    }
    for(const cookie of result.response.setCookies)headers.append("Set-Cookie",nativeApplicationSetCookie(cookie));
    if(/^text\/html(?:\s*;|$)/i.test(headers.get("content-type")??""))
      headers.set("Content-Security-Policy",`sandbox allow-scripts allow-same-origin allow-forms; frame-ancestors ${config.editorOrigin}; base-uri 'self'`);
    failureStage="response-body";
    let bytes=Buffer.from(result.response.bodyBase64,"base64");
    if(result.response.status>=200&&result.response.status<300&&/^text\/html(?:\s*;|$)/i.test(headers.get("content-type")??"")&&nativeResponseHasBody(request.method,result.response.status))
      bytes=Buffer.from(injectNativeIframeHmrBootstrap(bytes.toString("utf8"),config.editorOrigin,project.sourceVersion,
        request.method==="GET"&&!headers.has("content-disposition")&&request.headers.get("sec-fetch-dest")!=="iframe"?buildProjectId:undefined),"utf8");
    // Fixed numeric metrics only, emitted after both ownership/revision and grant checks.
    // Do not forward a generated application's Server-Timing or expose cross-origin timing.
    headers.set("Server-Timing",previewServerTimingHeader([
      {name:"gateway",durationMs:performance.now()-gatewayStarted},
      {name:"authorization",durationMs:authorizationMs},
      {name:"runner_roundtrip",durationMs:runnerMs},
      {name:"postcheck",durationMs:recheckMs},
    ]));
    if(request.method==="GET"&&result.response.status===200&&/^(image|font)\//i.test(headers.get("content-type")??""))
      headers.set("Content-Length",String(bytes.byteLength));
    headers.delete("Timing-Allow-Origin");
    budget.assert();
    return new Response(nativeResponseHasBody(request.method,result.response.status)?bytes:null,{status:result.response.status,headers});
  }catch(error){
    await mediaResponse?.body?.cancel().catch(()=>{});
    // Fixed categories only: never log URLs, cookies, tokens, source, payloads,
    // exception messages or any browser-supplied header values.
    if(failureStage==="runner-fetch" && error instanceof Error){
      const status=(error as Error&{status?:unknown}).status;
      if(typeof status==="number"&&Number.isInteger(status)&&status>=400&&status<=599)runnerStatus=status;
    }
    const resource=pathname.startsWith("/node_modules/")?"dependency":pathname.startsWith("/@vite/")||pathname.startsWith("/@id/")||pathname.startsWith("/@fs/")?"vite":pathname==="/"?"root":"application";
    console.warn("[ZOE-NATIVE-GATEWAY-FAILURE]",{requestId,sourceVersion:identity.sourceVersion,stage:failureStage,resource,runnerStatus,elapsedMs:Math.round(performance.now()-started)});
    // Preserve only the native transport's fixed temporary status. Never
    // return Runner authorization errors or retry a possibly applied POST.
    const runnerError=failureStage === "runner-fetch" && error instanceof RunnerHttpError ? error : null;
    const databaseUnavailable=runnerError?.code==="PREVIEW_DATABASE_UNAVAILABLE"&&runnerStatus===503;
    const staleRoute=runnerError?.code==="PREVIEW_ROUTE_STALE"&&runnerStatus===410;
    const temporaryTransport = runnerError?.code === "PREVIEW_TRANSPORT_UNAVAILABLE" || databaseUnavailable;
    const mediaStatus=failureStage==="media-stream"&&error instanceof Error&&error.name==="MediaHttpError"
      ? (error as Error&{status?:unknown}).status : undefined;
    const budgetError=error instanceof ZoeBuildRequestBudgetError?error:budget.signal.aborted?budget.failure():null;
    const status = budgetError?.status??(mediaStatus===429||mediaStatus===503 ? mediaStatus : staleRoute ? 503 : temporaryTransport && (runnerStatus === 503 || runnerStatus === 504) ? runnerStatus : 502);
    const headers = new Headers({"Cache-Control":"no-store","X-Request-Id":requestId});
    if (status === 503 && (request.method === "GET" || request.method === "HEAD")) headers.set("Retry-After","1");
    if(staleRoute)headers.set("X-ZoeBuild-Preview-Recovery","stale-route");
    return new Response(databaseUnavailable?"The application database is temporarily unavailable. Try again shortly.":"Preview unavailable.",{status,headers});
  }
}

export function isNativePreviewAdmissionPath(pathname:string):boolean{return pathname===NATIVE_PREVIEW_ADMISSION_PATH;}
