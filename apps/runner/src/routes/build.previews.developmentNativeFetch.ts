import type {Request,RequestHandler} from "express";
import {getRequiredActorKey} from "../middleware/serviceAuth.js";
import {fetchOwnedNativeDevelopmentApplication} from "../services/build/tanstackNativeDevelopmentPreview.js";
import {TanstackPreviewTransportError} from "../services/build/tanstackPreviewDockerTransport.js";
import {StandaloneDatabasePreviewUnavailable} from "../services/build/standaloneDatabasePreviewBinding.js";
import {previewObservability} from "../services/build/previewObservability.js";
import {DevelopmentPreviewRevisionTransitionError} from "../services/build/sharedPreviewRegistry.js";

const ACTOR=/^u:[0-9a-f]{64}$/;
const PREVIEW=/^preview_[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PROJECT=/^[A-Za-z0-9_-]{1,128}$/;
const REQUEST_ID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Dependencies=Readonly<{enabled:()=>boolean;actorKey:(req:Request)=>string;fetch:typeof fetchOwnedNativeDevelopmentApplication}>;
const production:Dependencies={enabled:()=>process.env.RUNNER_EXECUTION_POOL==="zoebuild",actorKey:getRequiredActorKey,fetch:fetchOwnedNativeDevelopmentApplication};

export function makeNativeDevelopmentFetchRoute(deps:Dependencies=production):RequestHandler {
  return async(req,res)=>{
    if(!deps.enabled())return res.status(404).json({ok:false,code:"NOT_FOUND"});
    const requestId=req.header("x-request-id")?.trim();
    try{
      const actorKey=deps.actorKey(req),previewId=String(req.params.previewId??"");
      const body=req.body as Record<string,unknown>;
      if(!body||typeof body!=="object"||Array.isArray(body)||!["buildProjectId,request,sourceVersion","buildProjectId,deadlineAtMs,request,sourceVersion"].includes(Object.keys(body).sort().join(","))||
          !ACTOR.test(actorKey)||!PREVIEW.test(previewId)||typeof body.buildProjectId!=="string"||!PROJECT.test(body.buildProjectId)||
          typeof body.sourceVersion!=="number"||!Number.isSafeInteger(body.sourceVersion)||body.sourceVersion<1||
          (body.deadlineAtMs!==undefined&&(typeof body.deadlineAtMs!=="number"||!Number.isSafeInteger(body.deadlineAtMs)||body.deadlineAtMs<1))||
          (requestId!==undefined&&!REQUEST_ID.test(requestId)))
        throw new Error("Invalid request.");
      const result=await deps.fetch({ownerKey:actorKey,previewId,buildProjectId:body.buildProjectId,
        sourceVersion:body.sourceVersion,request:body.request,...(typeof body.deadlineAtMs==="number"?{deadlineAtMs:body.deadlineAtMs}:{})});
      return res.status(200).json({ok:true,...result});
    }catch(error){
      if(error instanceof StandaloneDatabasePreviewUnavailable)
        {previewObservability.recordDevelopmentRouteFailure("database");return res.status(503).json({ok:false,code:"PREVIEW_DATABASE_UNAVAILABLE"});}
      // The exact current owner/project/version is fenced while its update
      // transaction runs. It is unavailable, not a missing or stale lease.
      if(error instanceof DevelopmentPreviewRevisionTransitionError&&error.reason==="updating"){
        previewObservability.recordDevelopmentRouteFailure("transport");
        res.setHeader("Retry-After","1");
        return res.status(503).json({ok:false,code:"PREVIEW_TRANSPORT_UNAVAILABLE"});
      }
      if(error instanceof TanstackPreviewTransportError){
        previewObservability.recordDevelopmentRouteFailure("transport");
        const status=error.stage==="deadline"?504:
          error.stage==="queue_capacity"||error.stage.startsWith("docker_exec_")?503:502;
        if(error.stage==="queue_capacity")res.setHeader("Retry-After","1");
        // Correlate the 502 with the bounded internal stage, never user data.
        console.warn("RUNNER native preview transport unavailable",{requestCorrelation:requestId&&REQUEST_ID.test(requestId)?requestId:"unavailable",stage:error.stage,status});
        return res.status(status).json({ok:false,code:"PREVIEW_TRANSPORT_UNAVAILABLE"});
      }
      // The service-authenticated caller receives one fixed stale-route class
      // for malformed, missing, expired and cross-identity leases. It reveals
      // no tenant detail, but lets the native gateway stop repeated 404 loops;
      // the canonical editor lifecycle performs any owner-authorized recovery.
      previewObservability.recordDevelopmentRouteFailure("stale");
      console.warn("RUNNER native preview route stale",{requestCorrelation:requestId&&REQUEST_ID.test(requestId)?requestId:"unavailable",category:"lease_or_route_identity",status:410});
      return res.status(410).json({ok:false,code:"PREVIEW_ROUTE_STALE"});
    }
  };
}
export const fetchNativeDevelopmentApplicationRoute=makeNativeDevelopmentFetchRoute();
