import {describe,it,expect,vi} from "vitest";
import {parseMediaGenerationInput,mediaGenerationFingerprint,runMediaImageGeneration} from "./zoeMediaGeneration";
import type {ZoeMediaProviderResult} from "./zoeMediaGenerationProvider";
const request={requestId:"a1234567-1234-4234-8234-123456789abc",kind:"image",prompt:"Blue sky",aspectRatio:"3:2",quality:"medium",background:"opaque"};
function fixture(){const job={id:request.requestId,assetId:"asset_example",state:"dispatching"};
  return {claim:vi.fn(async()=>({fresh:true,job})),generate:vi.fn(async():Promise<ZoeMediaProviderResult>=>({state:"completed",media:{mimeType:"image/png",bytes:new Uint8Array([1])},usage:null})),ingest:vi.fn(async(_id:string,_bytes:Uint8Array)=>{}),finish:vi.fn(async(_id:string,_state:"completed"|"uncertain")=>{})};}
describe("local media pilot",()=>{
  it("rejects provider overrides, video, invalid id and invalid reference",()=>{
    for(const extra of [{model:"other"},{kind:"video"},{requestId:"bad"},{referenceAssetId:"https://example.test"},{quality:"bad"}])expect(()=>parseMediaGenerationInput({...request,...extra})).toThrow();
  });
  it("fingerprints normalized requests, including reference and model",()=>{
    const a=parseMediaGenerationInput(request);expect(mediaGenerationFingerprint(a,"m")).toBe(mediaGenerationFingerprint(parseMediaGenerationInput({...request,prompt:" Blue sky "}),"m"));
    expect(mediaGenerationFingerprint(a,"m")).not.toBe(mediaGenerationFingerprint({...a,referenceAssetId:"asset_example"},"m"));
    expect(mediaGenerationFingerprint(a,"m")).not.toBe(mediaGenerationFingerprint(a,"n"));
  });
  it("claims before generation and ingests before completion",async()=>{
    const p=fixture();expect((await runMediaImageGeneration(p)).state).toBe("completed");
    expect(p.claim.mock.invocationCallOrder[0]).toBeLessThan(p.generate.mock.invocationCallOrder[0]!);
    expect(p.generate.mock.invocationCallOrder[0]).toBeLessThan(p.ingest.mock.invocationCallOrder[0]!);
    expect(p.ingest.mock.invocationCallOrder[0]).toBeLessThan(p.finish.mock.invocationCallOrder[0]!);
  });
  it("does not redispatch an existing job",async()=>{const p=fixture();p.claim.mockResolvedValueOnce({fresh:false,job:{id:request.requestId,assetId:"asset_example",state:"dispatching"}});await runMediaImageGeneration(p);expect(p.generate).not.toHaveBeenCalled();});
  it("does not dispatch after a failed database claim",async()=>{const p=fixture();p.claim.mockRejectedValueOnce(Error());await expect(runMediaImageGeneration(p)).rejects.toThrow();expect(p.generate).not.toHaveBeenCalled();});
  it("records an ambiguous provider outcome without retrying",async()=>{const p=fixture();p.generate.mockRejectedValueOnce(Error());expect((await runMediaImageGeneration(p)).state).toBe("uncertain");expect(p.generate).toHaveBeenCalledTimes(1);expect(p.ingest).not.toHaveBeenCalled();expect(p.finish).toHaveBeenCalledWith(request.requestId,"uncertain");});
  it("does not claim completion when importer fails",async()=>{const p=fixture();p.ingest.mockRejectedValueOnce(Error());expect((await runMediaImageGeneration(p)).state).toBe("uncertain");expect(p.generate).toHaveBeenCalledTimes(1);});
  it("does not redispatch if completion persistence fails",async()=>{const p=fixture();p.finish.mockRejectedValueOnce(Error());expect((await runMediaImageGeneration(p)).state).toBe("uncertain");expect(p.generate).toHaveBeenCalledTimes(1);expect(p.ingest).toHaveBeenCalledTimes(1);});
});

describe("internal metered image lifecycle",()=>{
  it("uses evidence completion after import and never ordinary completion",async()=>{
    const p=fixture();const completeWithEvidence=vi.fn(async(job:{id:string;assetId:string;state:string})=>({...job,state:"completed"}));
    expect((await runMediaImageGeneration({...p,completeWithEvidence})).state).toBe("completed");
    expect(p.ingest.mock.invocationCallOrder[0]).toBeLessThan(completeWithEvidence.mock.invocationCallOrder[0]!);
    expect(p.finish).not.toHaveBeenCalled();
  });
  it("marks uncertain on settlement failure without dispatch retry",async()=>{
    const p=fixture();const completeWithEvidence=vi.fn(async()=>{throw Error("settlement");});
    expect((await runMediaImageGeneration({...p,completeWithEvidence})).state).toBe("uncertain");
    expect(p.finish).toHaveBeenCalledWith(request.requestId,"uncertain");expect(p.generate).toHaveBeenCalledTimes(1);
  });
});
