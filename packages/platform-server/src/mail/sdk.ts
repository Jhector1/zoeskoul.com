export const applicationMailPath="/.well-known/zoemail/v1";
export type FormRequest={formId:string;requestKey:string;email:string;message:string;website?:string;file?:{name:string;data:string}};
export function applicationMail(invoke:(data:Record<string,unknown>)=>Promise<unknown>=async data=>{
 const res=await fetch(applicationMailPath,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});
 if(!res.ok)throw Error("SUBMISSION_UNAVAILABLE");return res.json();
}){
 return {
 submit:(form:FormRequest)=>invoke({...form,action:"submit"}),
 status:(formId:string,eventId:string)=>invoke({formId,eventId,action:"status"}),
 notify:(form:FormRequest)=>invoke({...form,action:"notify"}),
 render:(form:FormRequest)=>invoke({...form,action:"render"})
 };
}

// Shared, data-only proposal language. It has no authority to execute.
export const mailProposals = {
  "profile":["domain"],
  "form.save":["title","template","reply","acknowledge","kind","formId"],
  "design.ai":["prompt","source"],
  "design.preview":["subject","preheader","source"],
  "design.save":["subject","preheader","source","series","parent"],
  "design.test":["designId","recipient","hash"],
  "audience.create":["name","purpose"],
  "subscribers.list":["audienceId","q"],
  "campaign.create":["designId","senderId","audienceId","filter","budget","scheduledAt","timezone"],
  "campaign.validate":["campaignId"],
  "campaign.schedule":["campaignId"],
  "campaign.pause":["campaignId"],
  "campaign.cancel":["campaignId"],
  "campaign.analytics":["campaignId"],
} as const;
export function reviewProposal(action:string,fields:unknown){
 if(!Object.hasOwn(mailProposals,action)||!fields||typeof fields!=="object"||Array.isArray(fields))throw Error("INVALID_REQUEST");
 const allowed:readonly string[]=mailProposals[action as keyof typeof mailProposals];
 const entries=Object.entries(fields);
 if(entries.some(([key,v])=>!allowed.includes(key)||!["boolean","number","string"].includes(typeof v)||String(v).length>30000))throw Error("INVALID_REQUEST");
 return {action,fields:Object.fromEntries(entries) as Record<string,string|number|boolean>};
}

/** Chat suggestions are inert until the owner explicitly reviews them. */
export function readMailChatProposal(role:string,text:string){
 if(role!=="assistant"||text.length>34000)return null;
 const blocks=[...text.matchAll(/(?:^|\n)```json[ \t]*\r?\n([\s\S]*?)\r?\n```(?=\r?\n|$)/g)];
 if(blocks.length!==1)return null;
 try{
  const raw=JSON.parse(blocks[0]![1]!);
  if(!raw||typeof raw!=="object"||Object.keys(raw).sort().join(",")!=="action,fields"||typeof raw.action!=="string")return null;
  return reviewProposal(raw.action,raw.fields);
 }catch{return null;}
}
