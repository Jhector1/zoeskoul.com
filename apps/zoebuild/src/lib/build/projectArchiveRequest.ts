import {MediaHttpError} from "./privateMediaTransport";
export async function readProjectArchiveSelection(req:Request,limit=128*1024){
 const declared=req.headers.get("content-length");
 if(!/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers.get("content-type")??""))throw new MediaHttpError(400,"BUILD_PROJECT_FILE_INVALID");
 if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>limit))throw new MediaHttpError(413,"BUILD_MEDIA_REQUEST_TOO_LARGE");
 const reader=req.body?.getReader();if(!reader)throw new MediaHttpError(400,"BUILD_PROJECT_FILE_INVALID");
 try{let size=0;const chunks:Uint8Array[]=[];while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>limit)throw new MediaHttpError(413,"BUILD_MEDIA_REQUEST_TOO_LARGE");chunks.push(value);}
 const params=new URLSearchParams(Buffer.concat(chunks).toString("utf8"));if([...params.keys()].length!==1||!params.has("selection"))throw new MediaHttpError(400,"BUILD_PROJECT_FILE_INVALID");
 try{return JSON.parse(params.get("selection")!);}catch{throw new MediaHttpError(400,"BUILD_PROJECT_FILE_INVALID");}
 }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
