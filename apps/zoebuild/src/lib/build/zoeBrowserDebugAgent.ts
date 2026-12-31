import "server-only";
import {runWorkflow,type Authority} from "@zoeskoul/ai-client/workflow";
import {parseBrowserDebugCommand,type BrowserDebugObservation,type BrowserDebugCommand} from "@zoeskoul/build-executor-contracts";
import type {createZoeBrowserDebugAgent as engine,DebugCursor,ZoeBrowserDebugActivity} from "../../../../zoeai/src/browserAgent";
export type {ZoeBrowserDebugActivity,ZoeBrowserDebugClaim,ZoeBrowserDebugIdentity} from "../../../../zoeai/src/browserAgent";

// The cursor lives only for this synthetic renderer session. Selection and
// outcome remain independently fenced by Build's durable command journal.
export function createZoeBrowserDebugAgent(input:Parameters<typeof engine>[0],authority:Authority){
  let cursor:DebugCursor|undefined,busy=false,ended=false;
  async function advance(observation?:BrowserDebugObservation){
    if(busy||ended)throw Error("AGENT_BROWSER_DEBUG_RECONCILIATION_REQUIRED");
    busy=true;
    try{
      const {onActivity,...ports}=input;
      const result=await runWorkflow(authority,"debug",{...ports,cursor,observation});
      if(result.kind!=="done")throw Error("AGENT_BROWSER_DEBUG_RECONCILIATION_REQUIRED");
      const value=result.value as {cursor:DebugCursor,events:ZoeBrowserDebugActivity[],command?:BrowserDebugCommand};
      cursor=value.cursor;
      for(const event of value.events)try{onActivity?.(event);}catch{/* presentation */}
      if(observation)return parseBrowserDebugCommand(value.command,input.checks);
      ended=true;
    }catch(e){ended=true;throw e;}finally{busy=false;}
  }
  return {nextCommand:async(observation:BrowserDebugObservation)=>(await advance(observation))!,
    confirmClosed:async()=>{await advance();}};
}
