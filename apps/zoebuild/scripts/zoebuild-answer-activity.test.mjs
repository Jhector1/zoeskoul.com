import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createZoeAnswerActivityTracker} from "../src/lib/build/zoeAnswerActivity.ts";
import {zoeActivityIcon} from "../src/app/[locale]/projects/[buildProjectId]/zoeActivityIcon.ts";
const id="00000000-0000-4000-8000-000000000000";
test("live search records running before the real operation and completes the same row",async()=>{
 const events=[];
 const track=createZoeAnswerActivityTracker(id,async(key,event)=>events.push({key,event}));
 const answer=await track("web-search",async()=>{
  assert.equal(events.length,1);assert.equal(events[0].event.state,"running");
  assert.equal(zoeActivityIcon(events[0].event),"globe");
  return "answer";
 });
 assert.equal(answer,"answer");
 assert.equal(events.length,2);
 assert.equal(events[0].key,events[1].key);
 assert.equal(events[0].event.startedAt,events[1].event.startedAt);
 assert.equal(events[1].event.state,"completed");
 assert.equal(zoeActivityIcon(events[1].event),"globe");
});
test("source reads and errors have separate truthful icons",async()=>{
 const events=[];
 const track=createZoeAnswerActivityTracker(id,async(_,event)=>events.push(event));
 const error=Error("provider failed");
 await assert.rejects(track("source-read",async()=>{throw error}),e=>e===error);
 assert.equal(zoeActivityIcon(events[0]),"source-read");
 assert.equal(events[1].state,"failed");assert.equal(zoeActivityIcon(events[1]),"warning");
});
test("journal failures do not retry or lose provider results",async()=>{
 let calls=0;
 const track=createZoeAnswerActivityTracker(id,async()=>{throw Error("journal");});
 assert.equal(await track("web-search",async()=>{calls++;return "ok";}),"ok");
 assert.equal(calls,1);
});
test("normal thinking, source search, and application builds remain distinct",()=>{
 const step={kind:"step",stage:"model",state:"running",executionId:id,startedAt:1};
 assert.equal(zoeActivityIcon(step),"brain");
 assert.equal(zoeActivityIcon({...step,state:"completed",elapsedMs:1,action:"search"}),"inspect");
 assert.equal(zoeActivityIcon({...step,stage:"verification",workerProgress:{stage:"vite-build",sequence:1}}),"code");
});
test("authorization and rate limits precede the real web search activity",()=>{
 const read=path=>readFileSync(new URL(path,import.meta.url),"utf8");
 const answer=read("../src/lib/build/zoeAssistantAnswerService.ts");
 const stage=answer.indexOf('trackActivity("web-search"');
 assert.ok(stage>answer.indexOf('if(!zoePublicWebSearchEnabled())'));
 assert.ok(stage>answer.indexOf('if(!platform?.ok)'));
 assert.match(answer,/trackActivity\("web-search",async\(\)=>\{await checkAuthority\(\);return searchZoeConversation\(search.query\);\}\)/);
 const intent=read("../src/lib/build/zoeAssistantIntentService.ts");
 assert.match(intent,/createZoeAnswerActivityTracker\(executionId, \(key,activity\)=>execution!\.appendActivity\(key,activity\)\)/);
});
