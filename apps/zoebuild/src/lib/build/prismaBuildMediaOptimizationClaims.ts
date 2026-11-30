import "server-only";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {Prisma} from "@zoeskoul/db";
import type {BuildMediaOptimizationClaims} from "@zoeskoul/build-application";

/** Pilot-only ledger. No expiry, deletion, quota reset or automatic redispatch. */
export async function requireLocalMediaOptimizationDatabase(ownerId:string){
    const enabled=()=>process.platform==="darwin" && ["development","test"].includes(process.env.NODE_ENV??"") && process.env.ZOEBUILD_MEDIA_OPTIMIZATION_PILOT==="1" && !!ownerId && process.env.ZOEBUILD_MEDIA_PILOT_OWNER_ID===ownerId;
    if(!enabled())throw Error("MEDIA_OPTIMIZATION_PILOT_DISABLED");
    const url=new URL(process.env.DATABASE_URL??"");
    if(!["postgres:","postgresql:"].includes(url.protocol)||!["127.0.0.1","localhost","[::1]"].includes(url.hostname)||url.port!=="55432"||url.pathname!=="/learnoir_db"||(url.searchParams.get("schema")??"public")!=="public")throw Error("MEDIA_OPTIMIZATION_DB_REFUSED");
    const rows=await prisma.$queryRaw<Array<{db:string;addr:string;port:number;schema:string;recovery:boolean}>>`SELECT current_database() AS db, host(inet_server_addr()) AS addr, inet_server_port() AS port,current_schema() AS schema, pg_is_in_recovery() AS recovery`;
    const db=rows[0];if(rows.length!==1||!db||db.db!=="learnoir_db"||!["127.0.0.1","::1"].includes(db.addr)||db.port!==55432||db.schema!=="public"||db.recovery!==false)throw Error("MEDIA_OPTIMIZATION_DB_REFUSED");
}
export function createPrismaBuildMediaOptimizationClaims(ownerId:string):BuildMediaOptimizationClaims {
  const guard=()=>requireLocalMediaOptimizationDatabase(ownerId);
  return {
    async reserve(claim){
      await guard();if(claim.ownerId!==ownerId)throw Error("MEDIA_OPTIMIZATION_OWNER_REFUSED");
      try{return await prisma.$transaction(async tx=>{
        const source=await tx.buildMediaAsset.findFirst({where:{id:claim.sourceAssetId,ownerId,buildProjectId:claim.buildProjectId,sha256:claim.sourceSha256,state:"ready",visibility:"private",buildProject:{status:{not:"archived"},codeProject:{ownerId,archivedAt:null}}},select:{id:true}});
        if(!source)throw Error("MEDIA_OPTIMIZATION_SOURCE_REFUSED");
        const existing=await tx.buildMediaOptimizationAttempt.findUnique({where:{identity:claim.identity},select:{identity:true}});
        if(existing)return false;
        const utcDay=new Date().toISOString().slice(0,10);
        const slots=await tx.buildMediaOptimizationAttempt.findMany({where:{ownerId,utcDay},select:{dailySlot:true}});
        const occupied=new Set(slots.map(x=>x.dailySlot));
        const dailySlot=Array.from({length:12},(_,i)=>i+1).find(i=>!occupied.has(i));
        if(!dailySlot)return false;
        await tx.buildMediaOptimizationAttempt.create({data:{...claim,utcDay,dailySlot,state:"reserved"}});return true;
      },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});}
      catch(error){if(error&&typeof error==="object"&&"code" in error&&(error.code==="P2002"||error.code==="P2034"))return false;throw error;}
    },
    async settle(identity,state){await guard();await prisma.buildMediaOptimizationAttempt.updateMany({where:{identity,ownerId,state:"reserved"},data:{state,finishedAt:new Date()}});},
  };
}
