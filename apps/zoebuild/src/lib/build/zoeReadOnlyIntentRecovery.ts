/** Only platform-funded, read-only classification enters this retry boundary.
 * The caller performs fresh owner/authority fences outside each retry catch.
 * Never pass a mutation, metered generation, or a dispatch into classify. */
export async function retryZoeReadOnlyIntent<T>(port:Readonly<{
  authorize:()=>Promise<void>; classify:()=>Promise<T>;
  onExhausted?:(error:unknown)=>void;
  shouldRetry?:(error:unknown)=>boolean;
  sleep?:(ms:number)=>Promise<void>;
}>):Promise<T>{
  const sleep=port.sleep??(ms=>new Promise<void>(resolve=>setTimeout(resolve,ms)));
  for(let attempt=0;;attempt++){
    await port.authorize();
    let value:T;
    try{value=await port.classify();}
    catch(error){
      if(port.shouldRetry?.(error)===false)throw error;
      if(attempt>=2){port.onExhausted?.(error);throw error;}
      await sleep(250*2**attempt);
      continue;
    }
    await port.authorize();
    return value;
  }
}

/** Only a provider/response failure in the read-only classification is replayable. */
export function isRecoverableIntentCategory(category:string):boolean{
 return /^(MODEL_HTTP_(408|429|5[0-9]{2})|MODEL_NETWORK_FAILURE|MODEL_REPLY_(JSON|CONTRACT)_INVALID|MODEL_OUTPUT_(EMPTY|INCOMPLETE))$/.test(category);
}
