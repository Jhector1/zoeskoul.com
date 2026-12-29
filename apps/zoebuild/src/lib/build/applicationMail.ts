import "server-only";
import {readBoundedRequestBody} from "../commerce/readBoundedRequestBody";
export async function forwardApplicationMail(projectId:string,owner:string,input:unknown,privateApp=false){
 const secret=process.env.ZOEMAIL_GATEWAY_SECRET;
 if(process.env.NODE_ENV==="production"||!secret||secret.length<40||secret===process.env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET)throw Error("MAIL_DISABLED");
 const response=await fetch("http://127.0.0.1:3006/api/application",{method:"POST",redirect:"error",signal:AbortSignal.timeout(15000),
 headers:{"x-zoemail-authority":secret,"content-type":"application/json"},body:JSON.stringify({projectId,owner,input,privateApp})});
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
