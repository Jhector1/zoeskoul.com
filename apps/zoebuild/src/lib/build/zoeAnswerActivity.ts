import type {ZoeChatActivity} from "./zoeChatActivity";

export type ZoeAnswerActivityStage="web-search"|"source-read";
export type ZoeAnswerActivityTracker=<T>(stage:ZoeAnswerActivityStage,operation:()=>Promise<T>)=>Promise<T>;

/** Record real answer operations in the existing execution-scoped chat journal.
 * Presentation failures must not retry or replace the actual provider operation. */
export function createZoeAnswerActivityTracker(executionId:string,append:(key:string,activity:ZoeChatActivity)=>Promise<unknown>):ZoeAnswerActivityTracker{
  return async (stage,operation)=>{
    const startedAt=Date.now(),started=performance.now(),key="answer:"+stage;
    const record=async(state:"running"|"completed"|"failed")=>{
      try{
        await append(key,state==="running"?{kind:"step",stage,executionId,state,startedAt}:
          {kind:"step",stage,executionId,state,startedAt,elapsedMs:Math.round(performance.now()-started)});
      }catch{/* Activity is presentation, not operation authority. */}
    };
    await record("running");
    try{
      const value=await operation();
      await record("completed");
      return value;
    }catch(error){
      await record("failed");
      throw error;
    }
  };
}
