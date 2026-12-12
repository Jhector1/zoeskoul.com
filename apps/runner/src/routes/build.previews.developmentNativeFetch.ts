import type {Request,RequestHandler} from "express";
import {getRequiredActorKey} from "../middleware/serviceAuth.js";
import {fetchOwnedNativeDevelopmentApplication} from "../services/build/tanstackNativeDevelopmentPreview.js";
import {TanstackPreviewTransportError} from "../services/build/tanstackPreviewDockerTransport.js";
import {StandaloneDatabasePreviewUnavailable} from "../services/build/standaloneDatabasePreviewBinding.js";

const ACTOR=/^u:[0-9a-f]{64}$/;
const PREVIEW=/^preview_[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PROJECT=/^[A-Za-z0-9_-]{1,128}$/;
type Dependencies=Readonly<{enabled:()=>boolean;actorKey:(req:Request)=>string;fetch:typeof fetchOwnedNativeDevelopmentApplication}>;
const production:Dependencies={enabled:()=>process.env.RUNNER_EXECUTION_POOL==="zoebuild",actorKey:getRequiredActorKey,fetch:fetchOwnedNativeDevelopmentApplication};

export function makeNativeDevelopmentFetchRoute(deps:Dependencies=production):RequestHandler {
  return async(req,res)=>{
    if(!deps.enabled())return res.status(404).json({ok:false,code:"NOT_FOUND"});
    try{
      const actorKey=deps.actorKey(req),previewId=String(req.params.previewId??"");
      const body=req.body as Record<string,unknown>;
      if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).sort().join(",")!=="buildProjectId,request,sourceVersion"||
          !ACTOR.test(actorKey)||!PREVIEW.test(previewId)||typeof body.buildProjectId!=="string"||!PROJECT.test(body.buildProjectId)||
          typeof body.sourceVersion!=="number"||!Number.isSafeInteger(body.sourceVersion)||body.sourceVersion<1)
        throw new Error("Invalid request.");
      const result=await deps.fetch({ownerKey:actorKey,previewId,buildProjectId:body.buildProjectId,
        sourceVersion:body.sourceVersion,request:body.request});
      return res.status(200).json({ok:true,...result});
    }catch(error){
      if(error instanceof StandaloneDatabasePreviewUnavailable)
        return res.status(503).json({ok:false,code:"PREVIEW_DATABASE_UNAVAILABLE"});
      if(error instanceof TanstackPreviewTransportError){
        const status=error.stage==="deadline"?504:
          error.stage==="queue_capacity"||error.stage.startsWith("docker_exec_")?503:502;
        if(error.stage==="queue_capacity")res.setHeader("Retry-After","1");
        return res.status(status).json({ok:false,code:"PREVIEW_TRANSPORT_UNAVAILABLE"});
      }
      return res.status(404).json({ok:false,code:"NOT_FOUND"});
    }
  };
}
export const fetchNativeDevelopmentApplicationRoute=makeNativeDevelopmentFetchRoute();
