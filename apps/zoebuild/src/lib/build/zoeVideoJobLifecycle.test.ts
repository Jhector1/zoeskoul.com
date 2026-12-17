import {describe,it,expect,vi} from "vitest";
import {startDurableVideoJob,advanceDurableVideoJob,VideoImportValidationError,VIDEO_POLL_LIMIT,type VideoJob,type VideoJobPort,type VideoDispatchOutcome,type VideoPollOutcome,type VideoPollLease} from "./zoeVideoJobLifecycle";
import type {ZoeMediaProviderResult} from "./zoeMediaGenerationProvider";
import {parseVideoGenerationInput,videoGenerationFingerprint} from "./zoeVideoGenerationInput";
const id="a1234567-1234-4234-8234-123456789abc";
const job:VideoJob={id,assetId:"asset_"+id.replaceAll("-",""),state:"dispatching",providerJobId:null,videoAspectRatio:"16:9",videoDurationSeconds:5,videoResolution:"720p",pollAttempts:0};
const pending={...job,state:"pending",providerJobId:"v1_fixture",pollAttempts:1};
const request={requestId:id,kind:"video",prompt:"A house",aspectRatio:"16:9",durationSeconds:5,resolution:"720p"};
function fixture(){
  const lease={job:pending,leaseId:"lease-1"};
  const p={claim:vi.fn(async()=>({fresh:true,job})),saveDispatch:vi.fn(async(j:VideoJob,o:VideoDispatchOutcome)=>({...j,state:o.state,providerJobId:o.state==="pending"?o.providerJobId:null})),
    acquirePoll:vi.fn(async(_id:string):Promise<VideoPollLease|null>=>lease),read:vi.fn(async(_id:string)=>pending),
    finishPoll:vi.fn(async(l:VideoPollLease,o:VideoPollOutcome)=>({...l.job,state:o==="retry"?"pending":o})),
    generate:vi.fn(async():Promise<ZoeMediaProviderResult>=>({state:"pending",providerJobId:"v1_fixture"})),
    poll:vi.fn(async(_id:string):Promise<ZoeMediaProviderResult>=>({state:"completed",media:{mimeType:"video/mp4",bytes:new Uint8Array([1])},usage:null})),
    ingest:vi.fn(async(_lease:VideoPollLease,_bytes:Uint8Array)=>{})} satisfies VideoJobPort & Record<string,unknown>;
  return p;
}
describe("durable video pilot lifecycle",()=>{
  it("claims before one paid dispatch and persists provider ID before any polling",async()=>{const p=fixture();expect(await startDurableVideoJob(p,p.generate)).toMatchObject({state:"pending",providerJobId:"v1_fixture"});expect(p.claim.mock.invocationCallOrder[0]).toBeLessThan(p.generate.mock.invocationCallOrder[0]!);expect(p.generate.mock.invocationCallOrder[0]).toBeLessThan(p.saveDispatch.mock.invocationCallOrder[0]!);expect(p.poll).not.toHaveBeenCalled();});
  it("never redispatches an existing request",async()=>{const p=fixture();p.claim.mockResolvedValueOnce({fresh:false,job:pending});expect(await startDurableVideoJob(p,p.generate)).toEqual(pending);expect(p.generate).not.toHaveBeenCalled();});
  it("never dispatches after a claim error",async()=>{const p=fixture();p.claim.mockRejectedValueOnce(Error());await expect(startDurableVideoJob(p,p.generate)).rejects.toThrow();expect(p.generate).not.toHaveBeenCalled();});
  it("preserves uncertain dispatch without retry",async()=>{const p=fixture();p.generate.mockRejectedValueOnce(Error());expect((await startDurableVideoJob(p,p.generate)).state).toBe("uncertain");expect(p.generate).toHaveBeenCalledTimes(1);});
  it("does not overwrite an unacknowledged database transition",async()=>{const p=fixture();p.saveDispatch.mockRejectedValueOnce(Error());await expect(startDurableVideoJob(p,p.generate)).rejects.toThrow();expect(p.saveDispatch).toHaveBeenCalledTimes(1);});
  it("distinguishes provider failure from unknown output",async()=>{const p=fixture();p.generate.mockResolvedValueOnce({state:"failed",reason:"provider_cancelled"});expect((await startDurableVideoJob(p,p.generate)).state).toBe("failed");p.generate.mockResolvedValueOnce({state:"pending",providerJobId:"bad"});expect((await startDurableVideoJob(p,p.generate)).state).toBe("uncertain");});
  it("persists normalized terminal dispatch error and interaction ID without retry",async()=>{
    const p=fixture();p.generate.mockResolvedValueOnce({state:"failed",reason:"resource_exhausted",providerJobId:"v1_fixture"});
    await startDurableVideoJob(p,p.generate);
    expect(p.saveDispatch).toHaveBeenCalledWith(job,{state:"failed",failureCode:"resource_exhausted",providerJobId:"v1_fixture"});
    expect(p.generate).toHaveBeenCalledTimes(1);
  });
  it("persists terminal poll error without ingest or paid retry",async()=>{
    const p=fixture();p.poll.mockResolvedValueOnce({state:"failed",reason:"resource_exhausted",providerJobId:"v1_fixture"});
    await advanceDurableVideoJob(p,id,p.poll,p.ingest);
    expect(p.finishPoll).toHaveBeenCalledWith(expect.anything(),"failed","resource_exhausted");
    expect(p.ingest).not.toHaveBeenCalled();expect(p.generate).not.toHaveBeenCalled();
  });
  it("does not persist a mismatched terminal provider identity",async()=>{
    const p=fixture();p.poll.mockResolvedValueOnce({state:"failed",reason:"resource_exhausted",providerJobId:"v1_other"});
    expect((await advanceDurableVideoJob(p,id,p.poll,p.ingest)).state).toBe("uncertain");
    expect(p.finishPoll).toHaveBeenCalledWith(expect.anything(),"uncertain");
  });
  it("does not poll without a durable lease",async()=>{const p=fixture();p.acquirePoll.mockResolvedValueOnce(null);expect(await advanceDurableVideoJob(p,id,p.poll,p.ingest)).toEqual(pending);expect(p.poll).not.toHaveBeenCalled();});
  it("polls the exact persisted provider ID and ingests before completion",async()=>{const p=fixture();expect((await advanceDurableVideoJob(p,id,p.poll,p.ingest)).state).toBe("completed");expect(p.poll).toHaveBeenCalledWith("v1_fixture");expect(p.ingest.mock.invocationCallOrder[0]).toBeLessThan(p.finishPoll.mock.invocationCallOrder[0]!);});
  it("keeps a pending job resumable",async()=>{const p=fixture();p.poll.mockResolvedValueOnce({state:"pending",providerJobId:"v1_fixture"});expect((await advanceDurableVideoJob(p,id,p.poll,p.ingest)).state).toBe("pending");expect(p.ingest).not.toHaveBeenCalled();});
  it("rejects a mismatched provider identity",async()=>{const p=fixture();p.poll.mockResolvedValueOnce({state:"pending",providerJobId:"v1_other"});expect((await advanceDurableVideoJob(p,id,p.poll,p.ingest)).state).toBe("uncertain");});
  it("does not accept image bytes as video",async()=>{const p=fixture();p.poll.mockResolvedValueOnce({state:"completed",media:{mimeType:"image/png",bytes:new Uint8Array([1])},usage:null});expect((await advanceDurableVideoJob(p,id,p.poll,p.ingest)).state).toBe("uncertain");expect(p.ingest).not.toHaveBeenCalled();});
  it("retries only poll or immutable import after transient failure",async()=>{const p=fixture();p.ingest.mockRejectedValueOnce(Error());expect((await advanceDurableVideoJob(p,id,p.poll,p.ingest)).state).toBe("pending");expect(p.finishPoll).toHaveBeenCalledWith(expect.anything(),"retry");expect(p.generate).not.toHaveBeenCalled();});
  it("bounds repeated failed polling",async()=>{const p=fixture();p.acquirePoll.mockResolvedValueOnce({job:{...pending,pollAttempts:VIDEO_POLL_LIMIT},leaseId:"lease"});p.poll.mockRejectedValueOnce(Error());expect((await advanceDurableVideoJob(p,id,p.poll,p.ingest)).state).toBe("uncertain");});
  it("records real import stages in order and never dispatches",async()=>{
    const p=fixture();const stages:string[]=[];
    const port={...p,markImportStage:async(_lease:VideoPollLease,stage:string)=>{stages.push(stage);}};
    await advanceDurableVideoJob(port,id,async(_id,completed)=>{await completed?.();return p.poll(_id);},async(_lease,_bytes,validated)=>{await validated?.();});
    expect(stages).toEqual(["downloading","validating","saving"]);expect(p.generate).not.toHaveBeenCalled();
  });
  it("stops deterministic validation failure with the original job preserved",async()=>{
    const p=fixture();const stages:string[]=[];
    const port={...p,markImportStage:async(_lease:VideoPollLease,stage:string)=>{stages.push(stage);}};
    const result=await advanceDurableVideoJob(port,id,p.poll,async()=>{throw new VideoImportValidationError();});
    expect(result.state).toBe("uncertain");expect(stages).toEqual(["validating","validation_blocked"]);expect(p.generate).not.toHaveBeenCalled();
  });
  it("records retry after provider completion and storage failure",async()=>{
    const p=fixture();const stages:string[]=[];
    const port={...p,markImportStage:async(_lease:VideoPollLease,stage:string)=>{stages.push(stage);}};
    await advanceDurableVideoJob(port,id,async(_id,completed)=>{await completed?.();throw Error();},p.ingest);
    expect(stages).toEqual(["downloading","download_retry"]);stages.length=0;
    await advanceDurableVideoJob(port,id,p.poll,async(_l,_b,validated)=>{await validated?.();throw Error();});
    expect(stages).toEqual(["validating","saving","save_retry"]);expect(p.generate).not.toHaveBeenCalled();
  });
  it("stops after the separate bounded import attempt budget",async()=>{
    const p=fixture();p.acquirePoll.mockResolvedValueOnce({job:{...pending,videoImportStage:"download_retry",videoImportAttempts:3},leaseId:"lease"});
    const stages:string[]=[];const port={...p,markImportStage:async(_lease:VideoPollLease,stage:string)=>{stages.push(stage);}};
    const result=await advanceDurableVideoJob(port,id,async(_id,completed)=>{await completed?.();throw Error();},p.ingest);
    expect(result.state).toBe("uncertain");expect(stages).toEqual(["downloading","download_retry"]);expect(p.generate).not.toHaveBeenCalled();
  });
  it("does not claim successful completion on lost lease",async()=>{const p=fixture();p.finishPoll.mockRejectedValueOnce(Error());await expect(advanceDurableVideoJob(p,id,p.poll,p.ingest)).rejects.toThrow();expect(p.finishPoll).toHaveBeenCalledTimes(1);});
});
describe("video pilot input",()=>{
  it("validates bounded inputs and rejects provider URL, key, or overrides",()=>{expect(parseVideoGenerationInput(request)).toEqual(request);for(const change of [{kind:"image"},{model:"other"},{durationSeconds:15},{resolution:"1080p"},{referenceAssetId:"https://example.test"},{providerJobId:"v1_other"}])expect(()=>parseVideoGenerationInput({...request,...change})).toThrow();});
  it("binds fingerprint to normalized prompt, model and reference",()=>{const a=parseVideoGenerationInput(request);expect(videoGenerationFingerprint(a,"m")).toBe(videoGenerationFingerprint(parseVideoGenerationInput({...request,prompt:" A house "}),"m"));expect(videoGenerationFingerprint({...a,durationSeconds:10},"m")).not.toBe(videoGenerationFingerprint(a,"m"));expect(videoGenerationFingerprint({...a,referenceAssetId:"asset_"+"a".repeat(32)},"m")).not.toBe(videoGenerationFingerprint(a,"m"));});
});

describe("credit-funded durable completion hook",()=>{
  it("uses the evidence hook after import and does not call the unmetered finish",async()=>{
    const p=fixture();
    const completeWithEvidence=vi.fn(async(l:VideoPollLease,_result:Extract<ZoeMediaProviderResult,{state:"completed"}>)=>({...l.job,state:"completed"}));
    const port={...p,completeWithEvidence};
    expect(await advanceDurableVideoJob(port,id,p.poll,p.ingest)).toMatchObject({state:"completed"});
    expect(completeWithEvidence).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({state:"completed"}));
    expect(p.ingest.mock.invocationCallOrder[0]).toBeLessThan(completeWithEvidence.mock.invocationCallOrder[0]!);
    expect(p.finishPoll).not.toHaveBeenCalled();
    completeWithEvidence.mockRejectedValueOnce(Error("settlement blocked"));
    await expect(advanceDurableVideoJob(port,id,p.poll,p.ingest)).rejects.toThrow("settlement blocked");
    expect(p.finishPoll).not.toHaveBeenCalled();
  });
});
