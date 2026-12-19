import type { RequestHandler } from "express";
import { parseWorkerProgressScope } from "@zoeskoul/build-executor-contracts";
import { getRequiredActorKey } from "../middleware/serviceAuth.js";
import { nativePreviewStartupProgress } from "../services/build/nativePreviewStartupProgress.js";

export const readTanstackDevelopmentPreviewProgress:RequestHandler=(req,res)=>{
  res.setHeader("Cache-Control","no-store");
  const scope=parseWorkerProgressScope(req.body);
  if(process.env.RUNNER_EXECUTION_POOL!=="zoebuild"||!scope||scope.sourceVersion<1)
    return res.status(404).json({ok:false});
  try {
    const actor=getRequiredActorKey(req);
    const percent=nativePreviewStartupProgress.read(actor,scope);
    // Missing, expired, or another actor's attempt are indistinguishable.
    // A valid observation may arrive before startup registration. Null
    // is not progress evidence and reveals nothing about another actor.
    return res.status(200).json({ok:true,percent});
  } catch {return res.status(404).json({ok:false});}
};
