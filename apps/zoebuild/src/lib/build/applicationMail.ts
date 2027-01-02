import "server-only";
import {mailApplicationGateway,mailApplicationServicePath} from "@zoeskoul/app-config/mail";
import {readBoundedRequestBody} from "../commerce/readBoundedRequestBody";
export async function forwardApplicationMail(projectId:string,owner:string,input:unknown,privateApp=false){
 const gateway=process.env.ZOEMAIL_DIRECTORY_ENABLED==="1" ?
   await (await import("@zoeskoul/platform-server/mail/directory")).projectPeer("GATEWAY",projectId):
   mailApplicationGateway(process.env,projectId);
 if(!gateway || (gateway.staging && privateApp))throw Error("MAIL_DISABLED");
 if(gateway.staging){
   const {assertAccountsStagingDatabase}=await import("@zoeskoul/platform-server/auth/accountsStagingDatabaseRuntime");
   await assertAccountsStagingDatabase();
 }
 const body=JSON.stringify({projectId,owner,input,privateApp});
 if(Buffer.byteLength(body)>780000)throw Error("MAIL_REJECTED");
 const response=await fetch(gateway.origin+mailApplicationServicePath,{method:"POST",redirect:"error",signal:AbortSignal.timeout(15000),
 headers:{"x-zoemail-authority":gateway.secret,"content-type":"application/json"},body});
 if(!response.ok)throw Error("MAIL_REJECTED");
 return Response.json(await response.json(),{headers:{"Cache-Control":"no-store"}});
}
export async function previewMail(req:Request,projectId:string,owner:string,recheck:()=>Promise<void>){
 try{
 if(req.method!=="POST"||req.headers.get("content-type")!=="application/json")throw Error();
 const bytes=await readBoundedRequestBody(req,760000);
 if(!bytes)throw Error();
 const data=JSON.parse(Buffer.from(bytes).toString());
 await recheck();
 return await forwardApplicationMail(projectId,owner,data);
 }catch{return new Response(null,{status:403});}
}
