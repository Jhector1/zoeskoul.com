import {describe,expect,it} from "vitest";
import {canAdvanceZoeWorkerProgress,canCompleteZoeChatActivity,parseZoeChatActivity} from "./zoeChatActivity";
import {preferCompletedZoeChatStep} from "./zoeChatHistoryClient";
const executionId="12345678-1234-4234-8234-123456789abc";
const start={kind:"step",stage:"verification",executionId,state:"running",startedAt:123} as const;
const build={...start,workerProgress:{sequence:2,stage:"vite-build"}} as const;
const browser={...start,workerProgress:{sequence:6,stage:"browser"}} as const;
const final={...start,state:"completed",elapsedMs:1000,checks:["build-passed"]} as const;
describe("durable Worker progress",()=>{
  it("only advances exact running verification",()=>{
    expect(parseZoeChatActivity(browser)).toEqual(browser);
    expect(canAdvanceZoeWorkerProgress(start,build)).toBe(true);
    expect(canAdvanceZoeWorkerProgress(build,browser)).toBe(true);
    expect(canAdvanceZoeWorkerProgress(browser,build)).toBe(false);
    expect(canAdvanceZoeWorkerProgress(browser,browser)).toBe(false);
    expect(canAdvanceZoeWorkerProgress(build,{...browser,startedAt:456})).toBe(false);
    expect(canAdvanceZoeWorkerProgress(final,browser)).toBe(false);
    expect(canCompleteZoeChatActivity(browser,final)).toBe(true);
    expect(parseZoeChatActivity({...browser,stage:"model"})).toBeNull();
    expect(parseZoeChatActivity({...final,workerProgress:browser.workerProgress})).toBeNull();
  });
  it("does not allow a stale snapshot to rewind progress or terminal evidence",()=>{
    const row={role:"assistant" as const,text:"",clientTurnId:executionId,savedVersion:4};
    expect(preferCompletedZoeChatStep({...row,activity:build},{...row,activity:browser}).activity).toEqual(browser);
    expect(preferCompletedZoeChatStep({...row,activity:browser},{...row,activity:final}).activity).toEqual(final);
    expect(preferCompletedZoeChatStep({...row,activity:final},{...row,activity:browser}).activity).toEqual(final);
    expect(preferCompletedZoeChatStep({...row,activity:build},{...row,savedVersion:5,activity:browser}).activity).toEqual(build);
  });
});

it("stores only scoped browser operation state and reconciles a late running row",()=>{
  const running={kind:"browser",executionId,attemptId:"abcdefab-1234-4234-8234-123456789abc",step:{index:0,operation:"fill",state:"running"}} as const;
  const completed={...running,step:{...running.step,state:"completed"}} as const;
  expect(parseZoeChatActivity(running)).toEqual(running);
  expect(parseZoeChatActivity(completed)).toEqual(completed);
  expect(canCompleteZoeChatActivity(running,completed)).toBe(true);
  expect(canCompleteZoeChatActivity(completed,running)).toBe(false);
  expect(canCompleteZoeChatActivity(running,{...completed,step:{...completed.step,operation:"click"}})).toBe(false);
  expect(parseZoeChatActivity({...running,step:{...running.step,value:"password"}})).toBeNull();
  expect(parseZoeChatActivity({...running,raw:"secret"})).toBeNull();
  const row={role:"assistant" as const,text:"",clientTurnId:executionId,savedVersion:4};
  expect(preferCompletedZoeChatStep({...row,activity:running},{...row,activity:completed}).activity).toEqual(completed);
});
