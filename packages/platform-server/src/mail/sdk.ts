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

// The browser and Mail compiler share one editable starter and exact opt-out marker.
export const mailUnsubscribeToken = "{{unsubscribe}}";
export const mailDesignLimits = {subject:200,preheader:250,source:64000,prompt:4000,media:24,wireBytes:262144} as const;
export const mailDesignStarter = {
 subject:"A new collection",preheader:"See the latest",
 source:'<mjml><mj-body background-color="#eff5f2"><mj-section background-color="#103931"><mj-column><mj-text color="#ffffff" font-size="22px">Your brand</mj-text></mj-column></mj-section><mj-section background-color="#ffffff"><mj-column><mj-text font-size="30px" font-weight="bold">A new collection</mj-text><mj-text font-size="16px">Hello {{email}}, discover our latest work.</mj-text><mj-button href="https://example.org" background-color="#04694f">Explore the collection</mj-button></mj-column></mj-section><mj-section><mj-column><mj-text>Our newsletter · <a href="'+mailUnsubscribeToken+'">Unsubscribe</a></mj-text></mj-column></mj-section></mj-body></mjml>',
} as const;
export function hasMailUnsubscribeLink(html:string,text:string){
 return /<a\b[^>]*\shref=["']\{\{unsubscribe\}\}["']/.test(html) && text.includes(mailUnsubscribeToken);
}

type MailAiIdentity = {userId:string;authority:unknown};
type MailAiCommon = {projectId:string;identity:MailAiIdentity;requestId:string;prompt:string};
export type MailAiRequest = MailAiCommon & ({plan:true}|{plan:false;subject:string;preheader:string;source:string;media:{id:string;name:string;url:string}[]});
function mailAiRecord(value:unknown,keys:string):Record<string,unknown>{
 if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).sort().join(",")!==keys)throw Error("INVALID_REQUEST");
 return value as Record<string,unknown>;
}
function mailAiString(value:unknown,max:number):string{
 if(typeof value!=="string"||value.length>max||value.includes("\0"))throw Error("INVALID_REQUEST");
 return value;
}
/** One bounded, data-only wire contract. The receiver independently verifies the
 * Accounts proof, project ownership, pricing and credit authority before metering. */
export function parseMailAiRequest(value:unknown):MailAiRequest{
 const plan=(value as {plan?:unknown}|null)?.plan;
 if(typeof plan!=="boolean")throw Error("INVALID_REQUEST");
 const raw=mailAiRecord(value,plan?"identity,plan,projectId,prompt,requestId":"identity,media,plan,preheader,projectId,prompt,requestId,source,subject");
 const projectId=mailAiString(raw.projectId,128),requestId=mailAiString(raw.requestId,36),prompt=mailAiString(raw.prompt,mailDesignLimits.prompt);
 if(!/^[A-Za-z0-9_-]{1,128}$/.test(projectId)||! /^[0-9a-f-]{36}$/.test(requestId)||!prompt.trim())throw Error("INVALID_REQUEST");
 const identity=mailAiRecord(raw.identity,"authority,userId");
 const userId=mailAiString(identity.userId,128);
 if(!userId.trim()||!identity.authority||typeof identity.authority!=="object"||Array.isArray(identity.authority))throw Error("INVALID_REQUEST");
 const base={projectId,identity:{userId,authority:identity.authority},requestId,prompt};
 if(plan)return {...base,plan:true};
 if(!Array.isArray(raw.media)||raw.media.length>mailDesignLimits.media)throw Error("INVALID_REQUEST");
 const media=raw.media.map(item=>{
   const row=mailAiRecord(item,"id,name,url");
   const url=mailAiString(row.url,2048);
   if(!url.startsWith("https://"))throw Error("INVALID_REQUEST");
   return {id:mailAiString(row.id,128),name:mailAiString(row.name,240),url};
 });
 return {...base,plan:false,subject:mailAiString(raw.subject,mailDesignLimits.subject),preheader:mailAiString(raw.preheader,mailDesignLimits.preheader),source:mailAiString(raw.source,mailDesignLimits.source),media};
}

// Shared, data-only proposal language. It has no authority to execute.
export const mailProposals = {
  "mailbox.search":["q"],
  "mailbox.draft":["to","subject","body"],
  "mailbox.reply":["body"],
  "mailbox.send":["to","subject","body"],
  "automation.schedule":["campaignId"],
  "profile":["domain"],
  "form.save":["title","template","reply","acknowledge","kind","formId"],
  "design.ai":["prompt","source","subject","preheader"],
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
 if(typeof action!=="string"||!Object.hasOwn(mailProposals,action)||!fields||typeof fields!=="object"||Array.isArray(fields))throw Error("INVALID_REQUEST");
 const allowed:readonly string[]=mailProposals[action as keyof typeof mailProposals];
 const entries=Object.entries(fields);
 if(entries.some(([key,v])=>!allowed.includes(key)||!["boolean","number","string"].includes(typeof v)||String(v).length>30000))throw Error("INVALID_REQUEST");
 if(action.startsWith("mailbox.") || action==="automation.schedule"){
   if(entries.some(([key,v])=>typeof v!=="string" || v.includes("\0") ||
      (key!=="body" && /[\r\n]/.test(v))))throw Error("INVALID_REQUEST");
   const data=Object.fromEntries(entries);
   if(action==="mailbox.search" && (!data.q?.trim() || data.q.length>128))throw Error("INVALID_REQUEST");
   if(action==="automation.schedule" && !/^[a-f0-9-]{36}$/.test(data.campaignId??""))throw Error("INVALID_REQUEST");
   if(action.startsWith("mailbox.") && action!=="mailbox.search" &&
      (!data.body?.trim() || data.to?.length>1500 || data.subject?.length>512))throw Error("INVALID_REQUEST");
 }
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
