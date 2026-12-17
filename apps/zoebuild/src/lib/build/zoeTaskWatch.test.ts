import {it,expect} from "vitest";
import {acquireZoeTaskWatch,canContinueZoeRecoveredIntent,createZoeTaskWatchResponse,pendingZoeTaskWatchHandoff,readZoeTaskWatch,zoeTaskWatchRetryAfter,type ZoeTaskWatchHandoff} from "./zoeTaskWatch";
it("only a fresh post-receipt observation retires its scoped handoff",()=>{
  const first:ZoeTaskWatchHandoff={projectId:"p",executionId:"e",kind:"generation"};
  const retry:ZoeTaskWatchHandoff={...first};
  const verification:ZoeTaskWatchHandoff={projectId:"p",executionId:"v",kind:"verification"};
  expect(pendingZoeTaskWatchHandoff(first,null,"p")).toBe(first);
  expect(pendingZoeTaskWatchHandoff(first,first,"p")).toBeNull();
  expect(pendingZoeTaskWatchHandoff(retry,first,"p")).toBe(retry);
  expect(pendingZoeTaskWatchHandoff(verification,retry,"p")).toBe(verification);
  expect(pendingZoeTaskWatchHandoff(verification,verification,"p")).toBeNull();
  expect(pendingZoeTaskWatchHandoff(first,null,"other")).toBeNull();
  expect(pendingZoeTaskWatchHandoff(null,first,"p")).toBeNull();
});
it("honors Retry-After seconds and dates within the limiter window",()=>{
  expect(zoeTaskWatchRetryAfter("33",0)).toBe(33_000);
  expect(zoeTaskWatchRetryAfter("Thu, 01 Jan 1970 00:00:25 GMT",0)).toBe(25_000);
  expect(zoeTaskWatchRetryAfter("999999999",0)).toBe(3_600_000);
  expect(zoeTaskWatchRetryAfter("invalid",0)).toBe(0);
});
it("reconnect receives a complete authoritative snapshot and a change",async()=>{
  const controller=new AbortController();let count=0,releases=0;const values:unknown[]=[];
  const response=createZoeTaskWatchResponse({signal:controller.signal,release:()=>{releases++;},durationMs:1000,intervalMs:1,read:async()=>{
    count++;if(count>3)return null;return {key:count<3?"a":"b",active:true,payload:{state:"running",revision:count<3?"a":"b"}};
  }});
  await readZoeTaskWatch(response,async value=>{values.push(value);});
  expect(values).toEqual([{state:"running",revision:"a"},{state:"running",revision:"b"}]);expect(releases).toBe(1);
});
it("cancel releases watcher and does not trigger execution",async()=>{
  const controller=new AbortController();let releases=0;
  const response=createZoeTaskWatchResponse({signal:controller.signal,release:()=>{releases++;},intervalMs:1,read:async()=>({key:"a",active:true,payload:{state:"running"}})});
  const reader=response.body!.getReader();await reader.read();await reader.cancel();controller.abort();expect(releases).toBe(1);
});
it("connection limit is exact, released on disconnect, and owner-key scoped",()=>{
  const a=acquireZoeTaskWatch("test-a")!,b=acquireZoeTaskWatch("test-a")!,c=acquireZoeTaskWatch("test-b")!;
  expect(acquireZoeTaskWatch("test-a")).toBeNull();a();a();const d=acquireZoeTaskWatch("test-a");expect(d).not.toBeNull();b();c();d?.();
});
it("refuses malformed or empty streams",async()=>{
  await expect(readZoeTaskWatch(new Response("invalid",{headers:{"Content-Type":"text/event-stream"}}),async()=>{})).rejects.toThrow("TASK_WATCH_INCOMPLETE");
});
it("only settled intent-only explicit retry can retain the original billing identity",()=>{
  const row={purpose:"intent",status:"settled",result:"present",providerBound:true,pricedReceiptRecorded:true,reconciliationCase:false};
  const evidence={ok:true,state:"terminal",operations:[row]};expect(canContinueZoeRecoveredIntent(evidence)).toBe(true);
  for(const invalid of [{...evidence,state:"held"},{...evidence,coverage:"partial"},{...evidence,operations:[]},{...evidence,operations:[row,{...row,purpose:"edit"}]},{...evidence,operations:[{...row,result:"expired"}]},{...evidence,operations:[{...row,reconciliationCase:true}]}])expect(canContinueZoeRecoveredIntent(invalid)).toBe(false);
});
