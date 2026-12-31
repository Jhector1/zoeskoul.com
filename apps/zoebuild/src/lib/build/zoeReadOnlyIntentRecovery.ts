import {runWorkflow,type Authority} from "@zoeskoul/ai-client/workflow";

// Routing and credit-bearing effects are outside the read-only recovery boundary.
export async function retryZoeReadOnlyIntent<T>(port:Readonly<{
  scope:Authority["scope"];signal?:AbortSignal;authorize:()=>Promise<void>;classify:()=>Promise<T>;
  onExhausted?:(error:unknown)=>void;shouldRetry:(error:unknown)=>boolean;
}>):Promise<T>{
  let last:unknown;
  const result=await runWorkflow({scope:port.scope,signal:port.signal,check:port.authorize},"classification",{
    generate:port.classify,recoverModelStep:(e:unknown)=>{last=e;return port.shouldRetry(e)?"RETRY":null;}
  });
  if(result.kind==="exhausted"){port.onExhausted?.(last);throw last;}
  if(result.kind!=="done")throw Error("ZOEAI_CLASSIFICATION_UNAVAILABLE");
  return result.value as T;
}

/** Only a provider/response failure in the read-only classification is replayable. */
export function isRecoverableIntentCategory(category:string):boolean{
 return /^(MODEL_HTTP_(408|429|5[0-9]{2})|MODEL_NETWORK_FAILURE|MODEL_REPLY_(JSON|CONTRACT)_INVALID|MODEL_OUTPUT_(EMPTY|INCOMPLETE))$/.test(category);
}
