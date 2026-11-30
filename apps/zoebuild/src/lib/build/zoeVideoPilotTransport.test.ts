import {describe,it,expect} from "vitest";
import {visibleVideoJob,parseVideoPollCommand,assertVideoMatchesRequest} from "./zoeVideoPilotTransport";
const id="a1234567-1234-4234-8234-123456789abc";
const assetId="asset_"+id.replaceAll("-","");
describe("video pilot public contract",()=>{
  it("only exposes the asset ID after completion, never private identifiers",()=>{
    const job={id,assetId,state:"pending",providerJobId:"v1_secret",ownerId:"private"};
    expect(visibleVideoJob(job)).toEqual({id,state:"pending"});
    expect(visibleVideoJob({...job,state:"completed"})).toEqual({id,state:"completed",assetId});
  });
  it("only exposes allowlisted failure codes for failed jobs; legacy jobs remain readable",()=>{
    const job={id,assetId,state:"failed",providerJobId:"v1_private",failureCode:"resource_exhausted",message:"private"};
    expect(visibleVideoJob(job)).toEqual({id,state:"failed",failureCode:"resource_exhausted"});
    expect(visibleVideoJob({...job,failureCode:"secret"})).toEqual({id,state:"failed"});
    expect(visibleVideoJob({...job,failureCode:null})).toEqual({id,state:"failed"});
    expect(visibleVideoJob({...job,state:"pending"})).toEqual({id,state:"pending"});
  });
  it("exposes only allowlisted import stages on pending or uncertain jobs",()=>{
    const job={id,assetId,state:"pending",videoImportStage:"saving",providerJobId:"v1_secret"};
    expect(visibleVideoJob(job)).toEqual({id,state:"pending",videoImportStage:"saving"});
    expect(visibleVideoJob({...job,state:"uncertain",videoImportStage:"validation_blocked"})).toEqual({id,state:"uncertain",videoImportStage:"validation_blocked"});
    expect(visibleVideoJob({...job,videoImportStage:"private"})).toEqual({id,state:"pending"});
    expect(visibleVideoJob({...job,state:"completed"})).toEqual({id,state:"completed",assetId});
  });
  it("rejects invalid receipt identity or state",()=>{
    for(const change of [{id:"bad"},{assetId:"asset_other"},{state:"ready"}])expect(()=>visibleVideoJob({id,assetId,state:"pending",...change})).toThrow();
  });
  it("only accepts an exact poll command",()=>{
    expect(parseVideoPollCommand({kind:"poll",jobId:id})).toBe(id);
    for(const value of [null,[],{kind:"video",jobId:id},{kind:"poll",jobId:id,providerJobId:"v1_secret"},{kind:"poll",jobId:"../secret"},{kind:"poll",jobId:id,prompt:"extra"}])expect(parseVideoPollCommand(value)).toBeNull();
  });
  it("binds exact dimensions and bounded duration tolerance to the job",()=>{
    expect(()=>assertVideoMatchesRequest({videoAspectRatio:"16:9",videoDurationSeconds:5},{width:1280,height:720,durationMs:5000})).not.toThrow();
    expect(()=>assertVideoMatchesRequest({videoAspectRatio:"9:16",videoDurationSeconds:10},{width:720,height:1280,durationMs:10000})).not.toThrow();
    for(const change of [{width:720,height:1280},{durationMs:10000},{durationMs:NaN},{durationMs:3999}])expect(()=>assertVideoMatchesRequest({videoAspectRatio:"16:9",videoDurationSeconds:5},{width:1280,height:720,durationMs:5000,...change})).toThrow();
  });
});
