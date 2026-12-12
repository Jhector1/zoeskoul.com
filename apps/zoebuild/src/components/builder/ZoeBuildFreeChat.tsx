"use client";
import {useRef,useState} from "react";
import {ZoeBuildPromptComposer,type ZoeBuildPromptSubmission} from "./ZoeBuildPromptComposer";
import {ZoeBuildSkeleton} from "./ZoeBuildSkeleton";
import {formatCustomerCredits} from "../../app/[locale]/billing/customerCreditDisplay";
import type {FreeChatPresentation} from "@/lib/billing/v1FreeChatPresentation";

type Turn={id:string;prompt:string;answer:string};
export function ZoeBuildFreeChat({initial,locale}:{initial:FreeChatPresentation;locale:string}){
 const [status,setStatus]=useState(initial),[turns,setTurns]=useState<Turn[]>([]),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false);
 const pending=useRef<{operationId:string;prompt:string}|null>(null);
 async function submit(submission:ZoeBuildPromptSubmission){
  if(submission.files.length||!submission.prompt.trim()||new TextEncoder().encode(submission.prompt.trim()).length>6000)throw Error("Free chat accepts text up to 6,000 UTF-8 bytes.");
  const prompt=submission.prompt.trim();
  if(pending.current&&pending.current.prompt!==prompt)throw Error("Resolve the previous message before sending a different one.");
  const operation=pending.current??{operationId:crypto.randomUUID(),prompt};pending.current=operation;setBusy(true);
  try{
   const response=await fetch("/api/build/free-chat",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify(operation)});
   const data=await response.json();
   if(response.status===402&&data.code==="FREE_CHAT_CREDITS_EXHAUSTED"){pending.current=null;throw Error("Not enough Free credits for this request. Check billing before sending again.");}
   if(!response.ok){if([400,401,403,404,413,429].includes(response.status)){pending.current=null;throw Error("Free chat is unavailable for this request. Check your account or rate limit.");}throw Error("Free chat outcome is unconfirmed. Do not send another request; check billing.");}
   if(data.model!=="gpt-6-luna"||typeof data.text!=="string"||!data.text.trim()||typeof data.availableUnits!=="string"||!/^\d+$/.test(data.availableUnits)||BigInt(data.availableUnits)>50000n||data.storageBytes!=="1073741824"||typeof data.expiresAt!=="string"||!Number.isFinite(Date.parse(data.expiresAt)))throw Error("Free chat outcome could not be verified. Check billing.");
   setTurns(previous=>[...previous,{id:operation.operationId,prompt,answer:data.text}]);
   setStatus({kind:"active",monthlyUnits:"50000",availableUnits:data.availableUnits,storageBytes:data.storageBytes,expiresAt:data.expiresAt});pending.current=null;
  }catch(error){if(pending.current)setUncertain(true);throw error;}finally{setBusy(false);}
 }
 return <section className="mx-auto w-full max-w-3xl space-y-3" aria-label="Free chat">
  <div className="space-y-1"><h2 className="text-base font-medium">Ask Zoé</h2><p className="text-xs opacity-75">Free · Fast model · Text only</p>
   <p className="text-xs" aria-live="polite">{status.kind==="active"?`${formatCustomerCredits(status.availableUnits,locale)} AI credits · 1 GiB storage`:"Monthly allowance activation is pending. Refresh this page."} · <a className="underline" href={`/${encodeURIComponent(locale)}/billing`}>Billing</a></p>
  </div>
  <div aria-live="polite" className="space-y-3">{turns.map(turn=><article key={turn.id} className="space-y-2 text-sm"><p className="whitespace-pre-wrap break-words rounded-lg border border-current/10 p-2">{turn.prompt}</p><p className="whitespace-pre-wrap break-words">{turn.answer}</p></article>)}</div>
  <ZoeBuildPromptComposer variant="home" textOnly promptLocked={uncertain} placeholder="Ask Zoé…" onPrompt={submit}/>
  {busy&&<div role="status"><ZoeBuildSkeleton/><span className="text-xs">Thinking…</span></div>}
  {uncertain&&<p role="alert" className="text-xs">A previous request has an unconfirmed outcome. Check billing before starting another request.</p>}
  <p className="text-xs opacity-65">Pilot: messages are independent; this view does not persist conversation history.</p>
 </section>;
}
