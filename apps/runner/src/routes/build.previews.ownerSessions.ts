import type { RequestHandler } from "express";
import { getRequiredActorKey } from "../middleware/serviceAuth.js";
import { sharedFullStackPreviews } from "../services/build/sharedPreviewRegistry.js";
import { previewOwnerUsage } from "../services/build/tanstackPreviewCapacity.js";

const projectPattern=/^[A-Za-z0-9_-]{1,128}$/;
const previewPattern=/^preview_[0-9a-f-]{36}$/i;

/** Private service-authenticated owner control; never returns runtime URLs or tokens. */
export const ownerPreviewSessionsRoute:RequestHandler=async(req,res)=>{
  try {
    const owner=getRequiredActorKey(req);
    if(!/^u:[0-9a-f]{64}$/.test(owner))return res.status(403).json({ok:false,code:"FORBIDDEN"});
    const body=req.body;
    if(!body||typeof body!=="object"||Array.isArray(body))return res.status(400).json({ok:false,code:"INVALID_REQUEST"});
    if(body.action==="list"&&Object.keys(body).length===1){
      const sessions=sharedFullStackPreviews.list().filter(lease=>lease.ownerKey===owner).map(lease=>({
        buildProjectId:lease.buildProjectId,previewId:lease.id,
        state:sharedFullStackPreviews.stateForProject(owner,lease.buildProjectId),
      }));
      return res.status(200).json({ok:true,...previewOwnerUsage(owner),sessions});
    }
    if(typeof body.buildProjectId!=="string"||!projectPattern.test(body.buildProjectId))
      return res.status(400).json({ok:false,code:"INVALID_REQUEST"});
    if(body.action==="stop"&&Object.keys(body).length===3&&typeof body.previewId==="string"&&previewPattern.test(body.previewId)){
      await sharedFullStackPreviews.stopForOwner(owner,body.buildProjectId,body.previewId);
      return res.status(200).json({ok:true});
    }
    if(body.action==="resume"&&Object.keys(body).length===2){
      sharedFullStackPreviews.resumeForOwner(owner,body.buildProjectId);
      return res.status(200).json({ok:true});
    }
    return res.status(400).json({ok:false,code:"INVALID_REQUEST"});
  } catch(error){
    const message=error instanceof Error?error.message:"";
    const status=message==="Forbidden."?403:message==="Preview not found."?404:503;
    return res.status(status).json({ok:false,code:status===404?"PREVIEW_NOT_FOUND":status===403?"FORBIDDEN":"PREVIEW_CONTROL_UNCONFIRMED"});
  }
};
