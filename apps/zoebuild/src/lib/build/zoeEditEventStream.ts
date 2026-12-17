import {ZOE_EDIT_RESPONSE_MAX_BYTES} from "./zoeSourceEditLimits";
import {decodeZoeChatActivityRow} from "./zoeChatActivity";
import {publicZoeActivityText} from "./zoePublicActivityText";
import {readZoeStoredAssistantReply,type ZoeStoredAssistantReply} from "./zoeChatHistoryContract";
import {readZoeGenerationPause,readZoeGenerationCommit,type ZoeGenerationPause,type ZoeGenerationCommit} from "./zoeGenerationContinuation";
import type { ZoeSourceEditProposal } from "./zoeTargetedSourceEdit";
export type ZoeEditStreamEvent = {event: string; data: Record<string, unknown>};
export class ZoeEditStreamFailure extends Error {
  constructor(message:string,readonly storedReply:ZoeStoredAssistantReply|null,readonly code?:string){super(message);this.name="ZoeEditStreamFailure";}
}
type EditStreamReply={proposal:ZoeSourceEditProposal|null;clarification:string|null;paused?:ZoeGenerationPause;storedReply?:ZoeStoredAssistantReply;committed?:ZoeGenerationCommit};

/** Parse the authenticated same-origin edit stream; only typed events affect UI. */
export async function readZoeEditEventStream(input: Readonly<{
  response: Response;
  onCommentary?(text: string): void;
  onActivity?(turn:NonNullable<ReturnType<typeof decodeZoeChatActivityRow>>):void;
  onActivityUnavailable?():void;
  onStatus(phase: "model_requested" | "proposal_validated" | "build_verification"): void;
}>): Promise<EditStreamReply> {
  const reader = input.response.body?.getReader();
  if (!reader) throw new Error("AI edit returned no response stream.");
  const decoder = new TextDecoder();
  let buffer = "", bytes = 0;
  let completed:EditStreamReply|null=null;
  const parseEvent = (block: string) => {
    const event = block.split("\n").find(line => line.startsWith("event: "))?.slice(7);
    const raw = block.split("\n").filter(line => line.startsWith("data: ")).map(line => line.slice(6)).join("\n");
    if (!event || !raw) return;
    const data = JSON.parse(raw) as Record<string, unknown>;
    if (event === "status" && (data.phase === "model_requested" || data.phase === "proposal_validated" || data.phase === "build_verification")) {
      input.onStatus(data.phase);
    } else if (event === "commentary" && !completed && typeof data.text === "string" && data.text.length <= 800 && data.text.trim()) {
      const text=publicZoeActivityText(data.text);if(text)input.onCommentary?.(text);
    } else if(event==="activity"&&!completed){
      const turn=decodeZoeChatActivityRow(data);if(turn)input.onActivity?.(turn);
    } else if(event==="activity_unavailable"&&!completed){
      input.onActivityUnavailable?.();
    } else if (event === "failure") {
      throw new ZoeEditStreamFailure(typeof data.message === "string" ? data.message : "AI edit failed.",readZoeStoredAssistantReply(data.storedReply),typeof data.code==="string"?data.code:undefined);
    } else if(event==="committed"){
      const committed=data.ok===true?readZoeGenerationCommit(data.committed):null;
      if(!committed||completed||data.proposal!==undefined||data.clarification!==undefined||data.paused!==undefined)throw Error("Invalid committed generation response. Refresh saved source before retrying.");
      completed={proposal:null,clarification:null,committed};
    } else if(event==="paused" && data.ok===true){
      if(completed?.committed)throw Error("Conflicting generation response. Refresh saved source before retrying.");
      const paused=readZoeGenerationPause(data.paused);
      if(!paused)throw Error("Invalid generation pause response.");
      completed={proposal:null,clarification:null,paused,storedReply:readZoeStoredAssistantReply(data.storedReply)??undefined};
    } else if (event === "proposal" && data.ok === true && data.proposal && typeof data.proposal === "object") {
      if(completed?.committed)throw Error("Conflicting generation response. Refresh saved source before retrying.");
      completed = {proposal: data.proposal as ZoeSourceEditProposal, clarification: null,
        storedReply:readZoeStoredAssistantReply(data.storedReply)??undefined};
    } else if (event === "clarification" && data.ok === true &&
        typeof data.clarification === "string" && data.clarification.length <= 500) {
      if(completed?.committed)throw Error("Conflicting generation response. Refresh saved source before retrying.");
      completed = {proposal: null, clarification: data.clarification,storedReply:readZoeStoredAssistantReply(data.storedReply)??undefined};
    }
  };
  try {
    while (true) {
      const {value,done} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > ZOE_EDIT_RESPONSE_MAX_BYTES) throw new Error("AI edit stream exceeded the safe response size.");
      buffer += decoder.decode(value,{stream:true});
      buffer = buffer.replace(/\r\n/g,"\n");
      let end: number;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        parseEvent(buffer.slice(0,end));
        buffer = buffer.slice(end+2);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) parseEvent(buffer);
  } finally { reader.releaseLock(); }
  if (!completed) throw new Error("AI edit stream ended without a validated proposal or clarification.");
  return completed;
}
