import {readFile,rename,writeFile} from "node:fs/promises";
import type {MailPayloadCursor} from "./payloadStorage";

// This is a position hint only. All journal and object queries are still
// fenced by the attested tenant. Losing it just restarts a pass.
export async function loadPosition(directory:string,tenant:string):Promise<MailPayloadCursor>{
  try{
    const raw=await readFile(directory+"/cursor.json","utf8");
    if(raw.length>4096)return {};
    const {owner,cursor}=JSON.parse(raw);
    if(owner!==tenant || !cursor || typeof cursor!=="object" || Array.isArray(cursor))return {};
    const id=(v:unknown)=>typeof v==="string" && v.length<=256;
    const {delivery,message,submission,inquiry}=cursor;
    return {
      delivery:id(delivery?.deliveryId) && Number.isSafeInteger(delivery.attempt)?
        {deliveryId:delivery.deliveryId,attempt:delivery.attempt}:undefined,
      message:id(message?.boxId)&&id(message?.id)?{boxId:message.boxId,id:message.id}:undefined,
      submission:id(submission)?submission:undefined,inquiry:id(inquiry)?inquiry:undefined,
    };
  }catch{return {};}
}
export async function savePosition(directory:string,owner:string,cursor:MailPayloadCursor){
  const path=directory+"/cursor.json";
  await writeFile(path+".new",JSON.stringify({owner,cursor}),{mode:0o600,flush:true});
  await rename(path+".new",path);
}
