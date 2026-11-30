import {describe,it,expect,vi} from "vitest";
import {runZoeVideoBackgroundBatch,type DueVideoJob} from "./zoeVideoBackgroundBatch";
const now=new Date("2026-11-28T18:00:00Z");
const job:DueVideoJob={id:"a1234567-1234-4234-8234-123456789abc",ownerId:"owner_test",buildProjectId:"project_test",state:"pending",kind:"video",providerId:"gemini",modelId:"fixture",funding:"operator-pilot",providerJobId:"v1_fixture",nextPollAt:new Date(now.getTime()-1000),pollLeaseUntil:null};
const execute=(jobs:DueVideoJob[],advance=vi.fn(async(_job:DueVideoJob)=>{}))=>runZoeVideoBackgroundBatch({ownerId:job.ownerId,modelId:job.modelId,now,listDue:async()=>jobs,authorizeAndAdvance:advance});
describe("background video batch foundation",()=>{
  it("passes only a due scoped existing job to authorization",async()=>{const advance=vi.fn(async(_job:DueVideoJob)=>{});expect(await execute([job,job,{...job,ownerId:"other"},{...job,state:"completed"}],advance)).toEqual({processed:1,skipped:3,failed:0});expect(advance).toHaveBeenCalledExactlyOnceWith(job);});
  it("skips future, leased and unpersisted operations",async()=>{const advance=vi.fn(async(_job:DueVideoJob)=>{});expect(await execute([{...job,nextPollAt:new Date(now.getTime()+1)},{...job,pollLeaseUntil:new Date(now.getTime()+1)},{...job,providerJobId:null}],advance)).toEqual({processed:0,skipped:3,failed:0});expect(advance).not.toHaveBeenCalled();});
  it("isolates errors and never retries in the same pass",async()=>{const advance=vi.fn(async(_job:DueVideoJob)=>{throw Error("denied");});expect(await execute([job,job],advance)).toEqual({processed:0,skipped:1,failed:1});expect(advance).toHaveBeenCalledTimes(1);});
  it("rejects an unbounded list before invoking any work",async()=>{const advance=vi.fn(async(_job:DueVideoJob)=>{});await expect(execute([job,job,job,job,job],advance)).rejects.toThrow("MEDIA_VIDEO_BACKGROUND_BATCH_INVALID");expect(advance).not.toHaveBeenCalled();});
});
