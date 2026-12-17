/** Commands without payloads still arrive as a ReadableStream on Node HTTP
 * adapters. Validate actual bytes, never just the presence of a stream or a
 * caller-controlled Content-Length. Bound idle time and zero-chunk streams. */
export async function hasEmptyCommandBody(req:Request):Promise<boolean>{
 if(![null,"0"].includes(req.headers.get("content-length"))||req.bodyUsed||req.signal.aborted)return false;
 if(req.body===null)return true;
 if(req.body.locked)return false;
 const reader=req.body.getReader();
 let timer:ReturnType<typeof setTimeout>|undefined;
 const timeout=new Promise<null>(resolve=>{timer=setTimeout(()=>resolve(null),3000);});
 try{
  for(let i=0;i<32;i++){
   const row=await Promise.race([reader.read(),timeout]);
   if(!row||req.signal.aborted)return false;
   if(row.done)return true;
   if(row.value.byteLength!==0)return false;
  }
  return false;
 }catch{return false;}
 finally{clearTimeout(timer);void reader.cancel().catch(()=>{});reader.releaseLock();}
}
