/** Single bounded scheduling pass. The server supervisor supplies the same
 * current project ownership and durable funded-job lease as the browser route.
 * No timer, process registration or generation dispatch lives here. */
export type DueVideoJob=Readonly<{id:string;ownerId:string;buildProjectId:string;state:string;kind:string;providerId:string;modelId:string;funding:string;providerJobId:string|null;nextPollAt:Date|null;pollLeaseUntil:Date|null}>;
export async function runZoeVideoBackgroundBatch(input:{ownerId:string;modelId:string;now:Date;
  listDue:(ownerId:string,modelId:string,now:Date,take:number)=>Promise<readonly DueVideoJob[]>;
  authorizeAndAdvance:(job:DueVideoJob)=>Promise<void>;
}):Promise<{processed:number;skipped:number;failed:number}>{
  if(!input.ownerId||!input.modelId||!Number.isFinite(input.now.getTime()))throw Error("MEDIA_VIDEO_BACKGROUND_CONFIGURATION_INVALID");
  const max=4;
  const jobs=await input.listDue(input.ownerId,input.modelId,input.now,max);
  if(jobs.length>max)throw Error("MEDIA_VIDEO_BACKGROUND_BATCH_INVALID");
  let processed=0,skipped=0,failed=0;const seen=new Set<string>();
  for(const job of jobs){
    if(job.ownerId!==input.ownerId||!job.buildProjectId||job.kind!=="video"||job.providerId!=="gemini"||job.modelId!==input.modelId||job.funding!=="credit-metered"||job.state!=="pending"||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(job.id)||
      !job.providerJobId||!/^v1_[A-Za-z0-9_-]{1,197}$/.test(job.providerJobId)||
      !job.nextPollAt||!Number.isFinite(job.nextPollAt.getTime())||job.nextPollAt>input.now||
      (job.pollLeaseUntil&&(!Number.isFinite(job.pollLeaseUntil.getTime())||job.pollLeaseUntil>input.now))||seen.has(job.id)){skipped++;continue;}
    seen.add(job.id);
    // Serial processing; the existing database lease is the final authority.
    try{await input.authorizeAndAdvance(job);processed++;}catch{failed++;}
  }
  return {processed,skipped,failed};
}
