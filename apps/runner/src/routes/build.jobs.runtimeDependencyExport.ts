import type { RequestHandler } from "express";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { env } from "../lib/env.js";
import { authorizeDependencyExport, streamRuntimeDependencyTree } from "../services/build/runtimeDependencyExport.js";
import { previewDependencyLayerStore } from "../services/build/previewDependencyLayerStore.js";
import { generalWorkerVerificationEnabled } from "../services/build/tanstackWorkerRuntimePolicy.js";
import { withZoeBuildBuildSlot } from "../services/build/zoeBuildBuildCapacity.js";

// Global service authentication and execution-pool guard run before this route.
export const exportRuntimeDependencyRoute:RequestHandler=async(req,res)=>{
  if(process.env.RUNNER_EXECUTION_POOL!=="zoebuild"||!generalWorkerVerificationEnabled()){res.status(404).json({ok:false});return;}
  const stop=new AbortController();const close=()=>stop.abort();res.once("close",close);
  const timer=setTimeout(close,480_000);
  try{
    const scope=authorizeDependencyExport(req.header("x-actor-key")??"",req.body,env.runnerSharedSecret);
    await withZoeBuildBuildSlot(async()=>{
      const lease=await previewDependencyLayerStore.acquire(scope.receipt.layerKey);
      if(!lease)throw new Error("RUNTIME_DEPENDENCY_EXPORT_UNAVAILABLE");
      try{
        const tree=await lease.attestRuntimeTree?.();const d=scope.receipt;
        if(!tree||tree.format!==d.format||tree.treeSha256!==d.treeSha256||tree.treeBytes!==d.treeBytes||tree.treeEntries!==d.treeEntries||stop.signal.aborted)throw new Error("RUNTIME_DEPENDENCY_EXPORT_UNAVAILABLE");
        res.setHeader("Cache-Control","no-store");res.setHeader("Content-Type","application/vnd.zoebuild.dependency-tree-v1");
        await pipeline(Readable.from(streamRuntimeDependencyTree(lease.nodeModulesDir,d,stop.signal)),res,{signal:stop.signal});
      }finally{lease.release();}
    });
  }catch{if(!res.headersSent&&!res.destroyed)res.status(409).json({ok:false,code:"RUNTIME_DEPENDENCY_EXPORT_UNAVAILABLE"});else res.destroy();}
  finally{clearTimeout(timer);res.off("close",close);}
};
