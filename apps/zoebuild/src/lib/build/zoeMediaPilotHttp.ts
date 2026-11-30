import "server-only";
import {resolveBuildAccess} from "@zoeskoul/build-application";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {requirePrivateMediaProject} from "./privateBuildMediaHttp";
import {MediaPilotError} from "./zoeMediaImagePilot";
const MAX_BODY=24*1024;
export async function authorizeMediaPilot(req:Request,buildProjectId:string,enabled:(env:Readonly<Record<string,string|undefined>>,ownerId:string)=>boolean){
  if(process.env.NODE_ENV!=="development" || process.env.ZOEBUILD_MEDIA_PILOT_ENABLED!=="1" ||
    process.platform!=="darwin")
    throw new MediaPilotError("MEDIA_PILOT_DISABLED",404);
  const authorized=await requirePrivateMediaProject(req,buildProjectId);
  if(!enabled(process.env,authorized.userId) || !resolveBuildAccess(authorized.access).canEditWithAi)
    throw new MediaPilotError("MEDIA_PILOT_DISABLED",404);
  // Actual connected DB identity, not a claim made by a browser or config label.
  const rows=await prisma.$queryRaw<Array<{db:string;addr:string;port:number;schema:string;recovery:boolean}>>`
    SELECT current_database() AS db, host(inet_server_addr()) AS addr, inet_server_port() AS port,
      current_schema() AS schema, pg_is_in_recovery() AS recovery`;
  if(rows.length!==1 || rows[0]?.db!=="learnoir_db" || rows[0]?.port!==55432 ||
    !["127.0.0.1","::1"].includes(rows[0].addr) || rows[0].schema!=="public" || rows[0].recovery!==false)throw new MediaPilotError("MEDIA_PILOT_DB_REFUSED",503);
  return authorized;
}
export async function readMediaPilotBody(req:Request):Promise<unknown>{
  if(req.headers.get("content-type")?.split(";")[0]!=="application/json" || !req.body)
    throw new MediaPilotError("MEDIA_PILOT_INPUT_INVALID",400);
  const reader=req.body.getReader();const chunks:Uint8Array[]=[];let size=0;
  try { for(;;){const item=await reader.read();if(item.done)break;
    size+=item.value.byteLength;if(size>MAX_BODY)throw new MediaPilotError("MEDIA_PILOT_INPUT_TOO_LARGE",413);
    chunks.push(item.value);
  } } finally {await reader.cancel().catch(()=>undefined);reader.releaseLock();}
  try{return JSON.parse(Buffer.concat(chunks,size).toString("utf8"));}
  catch{throw new MediaPilotError("MEDIA_PILOT_INPUT_INVALID",400);}
}
