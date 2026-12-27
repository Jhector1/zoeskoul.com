import {test} from "vitest";
import assert from "node:assert/strict";
import {WORKING_PREVIEW_MIN} from "@zoeskoul/build-executor-contracts";
import {createDevelopmentPreviewEditorLifecycle} from "./reactPreviewDevelopmentEditorLifecycle";
import {DevelopmentBrowserSessionError,type DevelopmentBrowserSession} from "./reactPreviewDevelopmentBrowserSession";
const flush=async()=>{for(let i=0;i<5;i++)await new Promise<void>(r=>setImmediate(r));};
function fixture(code:"START_CONFLICT"|"ACCESS_DENIED",always=false){
 let attempts=0,current:DevelopmentBrowserSession|null=null;
 const documents:number[]=[],failures:string[]=[];
 const start=async(version:number)=>{
  attempts++;
  if(always||attempts===1)throw new DevelopmentBrowserSessionError(code,"test",code==="ACCESS_DENIED"?403:409);
  return current={sourceVersion:version,previewId:"test",documentUrl:"https://preview.example/",grantIssuedAt:0};
 };
 const lifecycle=createDevelopmentPreviewEditorLifecycle({controller:{start,restart:start,update:start,renew:async()=>current!,snapshot:()=>current,renewalDue:()=>false,close:()=>{current=null;}},onDocument:s=>documents.push(s.sourceVersion),onWaiting:()=>{},onFailure:e=>failures.push(e?.code??"unknown"),maxRecoveryAttempts:2,recoveryDelay:async()=>{}});
 return {lifecycle,documents,failures,attempts:()=>attempts};
}
test("a transient working-head conflict retries without claiming stale readiness",async()=>{
 const x=fixture("START_CONFLICT");
 x.lifecycle.savedRevision(WORKING_PREVIEW_MIN,true);await flush();
 assert.equal(x.attempts(),2);assert.deepEqual(x.documents,[WORKING_PREVIEW_MIN]);assert.deepEqual(x.failures,[]);
 x.lifecycle.savedRevision(1,true);await flush();assert.deepEqual(x.documents,[WORKING_PREVIEW_MIN,1]);x.lifecycle.dispose();
});
test("working-head conflicts have a finite retry bound and denied access never retries",async()=>{
 const x=fixture("START_CONFLICT",true);x.lifecycle.savedRevision(WORKING_PREVIEW_MIN,true);await flush();assert.equal(x.attempts(),3);assert.deepEqual(x.failures,["START_CONFLICT"]);x.lifecycle.dispose();
 const y=fixture("ACCESS_DENIED");y.lifecycle.savedRevision(WORKING_PREVIEW_MIN,true);await flush();assert.equal(y.attempts(),1);assert.deepEqual(y.failures,["ACCESS_DENIED"]);y.lifecycle.dispose();
 const z=fixture("START_CONFLICT");z.lifecycle.savedRevision(1,true);await flush();assert.equal(z.attempts(),1);assert.deepEqual(z.failures,["START_CONFLICT"]);z.lifecycle.dispose();
});
