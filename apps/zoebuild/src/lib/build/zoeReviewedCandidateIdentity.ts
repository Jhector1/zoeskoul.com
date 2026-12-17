import type {ZoeSourceEditProposal} from "./zoeTargetedSourceEdit";
/** Compare the owner-visible candidate with the authenticated checkpoint read.
 * Preview snippets and summaries are presentation, not source authority. */
export function sameReviewedCandidate(expected:ZoeSourceEditProposal,actual:unknown):boolean{
 if(!actual||typeof actual!=="object"||Array.isArray(actual)||!expected.savedTaskId)return false;
 const candidate=actual as Partial<ZoeSourceEditProposal>;
 if(candidate.baseVersion!==expected.baseVersion||candidate.savedTaskId!==expected.savedTaskId||!Array.isArray(candidate.edits)||!candidate.edits.length||candidate.edits.length!==expected.edits.length)return false;
 const key=(edits:readonly unknown[])=>{
  const seen=new Set<string>();const rows:Array<readonly [string,string,string,boolean]>=[];
  for(const item of edits){
   if(!item||typeof item!=="object")return null;
   const e=item as Record<string,unknown>;
   if(typeof e.path!=="string"||!e.path||seen.has(e.path)||typeof e.beforeSha256!=="string"||!/^[a-f0-9]{64}$/.test(e.beforeSha256)||typeof e.content!=="string"||(e.create!==undefined&&e.create!==true&&e.create!==false))return null;
   seen.add(e.path);rows.push([e.path,e.beforeSha256,e.content,e.create===true]);
  }
  return JSON.stringify(rows.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0));
 };
 const left=key(expected.edits);return left!==null&&left===key(candidate.edits);
}

/** Browser only: approve the exact checkpoint, then reconcile an uncertain
 * acknowledgement through observation. No edit stream, PATCH or model call. */
export async function submitReviewedCandidateApproval(input:Readonly<{
 projectId:string;proposal:ZoeSourceEditProposal;executionId:string;isCurrent:()=>boolean;
 request?:typeof fetch;
}>):Promise<"accepted"|"unconfirmed">{
 const {projectId,proposal,executionId,isCurrent}=input;
 const request=input.request??fetch,operationId=proposal.savedTaskId,version=proposal.baseVersion;
 if(!operationId||!isCurrent())throw Error("The saved proposal is no longer current. Review Saved generation work again.");
 const root=`/api/build/projects/${encodeURIComponent(projectId)}/assistant`,url=`${root}/submissions`;
 const metadata=await request(`${root}/tasks?operationId=${encodeURIComponent(operationId)}&resumeMetadata=1`,{credentials:"same-origin",cache:"no-store"});
 const meta=await metadata.json().catch(()=>null),hash=meta?.resume?.checkpointSha256;
 if(!metadata.ok||meta?.resume?.sourceScope!=="ordinary"||meta.resume.sourceVersion!==version||typeof hash!=="string"||!/^[a-f0-9]{64}$/.test(hash)||!isCurrent())throw Error("The saved proposal could not be confirmed. Review Saved generation work again.");
 const read=await request(`${root}/tasks?operationId=${encodeURIComponent(operationId)}&review=1&checkpointSha256=${hash}`,{credentials:"same-origin",cache:"no-store"});
 const candidate=await read.json().catch(()=>null);
 if(!read.ok||candidate?.ok!==true||!sameReviewedCandidate(proposal,candidate.proposal)||!isCurrent())throw Error("The reviewed proposal changed. No approval was submitted. Reopen Saved generation work.");
 const command={command:"resume_saved",confirmed:true,operationId,executionId,sourceVersion:version,checkpointSha256:hash,autoApplyVerified:true,upgradeExistingMedia:false,approvalOnly:true};
 const response=await request(url,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(command)}).catch(()=>null);
 const accepted=(value:unknown)=>!!value&&typeof value==="object"&&"ok" in value&&value.ok===true&&"receipt" in value&&!!value.receipt&&typeof value.receipt==="object"&&"executionId" in value.receipt&&value.receipt.executionId===executionId&&"state" in value.receipt&&value.receipt.state==="accepted";
 if(response?.status===202&&accepted(await response.json().catch(()=>null)))return "accepted";
 if(!response||response.status>=500||response.status===202){
  const query=new URLSearchParams({command:"resume_saved",operationId,executionId,sourceVersion:String(version)});
  const receipt=await request(`${url}?${query}`,{credentials:"same-origin",cache:"no-store"}).catch(()=>null);
  if(receipt?.ok===true&&accepted(await receipt.json().catch(()=>null)))return "accepted";
 }
 return "unconfirmed";
}
