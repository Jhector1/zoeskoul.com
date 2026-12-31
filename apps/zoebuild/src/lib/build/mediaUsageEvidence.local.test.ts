import {describe,it,expect,vi} from "vitest";
import {reviewGeminiVideoUsage} from "./geminiVideoUsageReview";
import {redactMediaUsageEvidence} from "./mediaUsageEvidenceRedaction";
import {createZoeGeminiVideoProvider,ZOE_GEMINI_VIDEO_MODEL} from "@zoeskoul/ai-core/zoeGeminiVideoGeneration";
vi.mock("server-only",()=>({}));
const enabled=process.env.ZOEBUILD_MEDIA_USAGE_REVIEW==="READ_EXISTING_LOCAL_VIDEO_ONLY";
describe.runIf(enabled)("Local media usage evidence (no generation)",()=>{
  it("retrieves the latest operator pilot video usage for the configured owner",async()=>{
    const url=new URL(process.env.DATABASE_URL??"");
    if(!["postgres:","postgresql:"].includes(url.protocol)||!["localhost","127.0.0.1","[::1]"].includes(url.hostname)||
      url.port!=="55432"||url.pathname!=="/learnoir_db"||(url.searchParams.get("schema")??"public")!=="public"||url.searchParams.has("options"))throw Error("MEDIA_REVIEW_LOCAL_DATABASE_REQUIRED");
    const owner=process.env.ZOEBUILD_MEDIA_PILOT_OWNER_ID;
    if(!owner?.trim())throw Error("MEDIA_REVIEW_PILOT_OWNER_REQUIRED");
    const {getPrismaClient}=await import("@zoeskoul/db");const db=getPrismaClient();
    try{
      const [identity]=await db.$queryRaw<Array<{db:string;schema:string;addr:string;port:number;replica:boolean}>>`SELECT current_database() AS db,current_schema() AS schema,host(inet_server_addr()) AS addr,inet_server_port() AS port,pg_is_in_recovery() AS replica`;
      if(identity?.db!=="learnoir_db"||identity.schema!=="public"||identity.port!==55432||identity.replica!==false||!["127.0.0.1","::1"].includes(identity.addr))throw Error("MEDIA_REVIEW_LOCAL_DATABASE_REQUIRED");
      const jobs=await db.buildMediaGenerationJob.findMany({where:{ownerId:owner,kind:"video",providerId:"gemini",modelId:ZOE_GEMINI_VIDEO_MODEL,funding:"operator-pilot",providerJobId:{not:null},state:{in:["completed","uncertain","pending"]}},orderBy:[{createdAt:"desc"},{id:"desc"}],take:1,select:{providerJobId:true,state:true,videoDurationSeconds:true,videoResolution:true}});
      const job=jobs[0];
      if(!job?.providerJobId)throw Error("MEDIA_USAGE_REVIEW_NO_EXISTING_JOB");
      let calls=0;
      const provider=createZoeGeminiVideoProvider({model:ZOE_GEMINI_VIDEO_MODEL,apiKey:process.env.GEMINI_API_KEY??"",fetchImpl:async(input,init)=>{
        const expected=`https://generativelanguage.googleapis.com/v1beta/interactions/${encodeURIComponent(job.providerJobId!)}`;
        if(String(input)!==expected||init?.method!=="GET"||++calls!==1)throw Error("MEDIA_REVIEW_GET_ONLY");
        return fetch(input,init);
      }});
      try{
        const usage=await provider.inspectCompletedUsage(job.providerJobId);
        expect(calls).toBe(1);
        console.log("MEDIA_USAGE_EVIDENCE="+JSON.stringify({model:ZOE_GEMINI_VIDEO_MODEL,localState:job.state,durationSeconds:job.videoDurationSeconds,resolution:job.videoResolution,usage:redactMediaUsageEvidence(usage)}));
        if(usage==null)throw Error("MEDIA_USAGE_REVIEW_MISSING");
        try{
          const candidate=reviewGeminiVideoUsage(ZOE_GEMINI_VIDEO_MODEL,usage);
          console.log("MEDIA_USAGE_PRICE_CANDIDATE="+JSON.stringify(candidate));
          console.log("MEDIA_USAGE_REVIEW=COUNTERS_RECONCILED_REVIEW_ONLY");
        }catch{
          console.log("MEDIA_USAGE_REVIEW=COUNTERS_INCOMPLETE_OR_UNSUPPORTED");
        }
      }catch{
        throw Error("MEDIA_USAGE_REVIEW_PROVIDER_EVIDENCE_UNAVAILABLE");
      }finally{console.log("EXISTING_INTERACTION_GETS="+calls);console.log("NEW_GENERATION_POSTS=0");console.log("DATABASE_WRITES=0");}
    }finally{await db.$disconnect();}
  },90000);
});
