import {describe,it,expect,vi} from "vitest";
import {parseZoeSemanticIntent,zoeSemanticIntentSchema} from "./zoeSemanticIntent";
import {zoeVideoChatReceipt,readZoeVideoChatReceipt,readZoeVideoResponse,requestZoeChatVideo,readOrAdvanceZoeVideo,ZoeVideoStatusPaused,ZoeVideoDispatchRejected,zoeVideoChatRejectionReceipt,readZoeVideoChatRejection,videoChatRejectionAt,videoChatRejectionMessage,isZoeVideoChatReceiptRejected} from "./zoeChatVideoGeneration";
const id="12345678-1234-4123-8123-123456789abc";
const assetId="asset_"+id.replaceAll("-","");
const ref="asset_"+"a".repeat(32);
const projectId="project_123";
const base={action:"generate_video",pagePath:"none",provider:"",reply:"",conversationMode:"act",runtimeSupport:"not-applicable",videoPrompt:"A cinematic house",videoAspectRatio:"16:9",videoDurationSeconds:5,videoReferenceAssetId:"",videoPlacement:"none"};
const input=()=>({projectId,requestId:id,video:{prompt:"A cinematic house",aspectRatio:"16:9" as const,durationSeconds:5 as const},signal:new AbortController().signal});
const pending=()=>Response.json({ok:true,job:{id,state:"pending"}},{status:202});
describe("unified chat video generation",()=>{
  it("preserves disabled and image-only schemas",()=>{
    expect(zoeSemanticIntentSchema().required).not.toContain("videoPrompt");expect(zoeSemanticIntentSchema(true).required).not.toContain("videoPrompt");
    expect(()=>parseZoeSemanticIntent(base,true)).toThrow("BUILD_INTENT_INVALID");expect(()=>parseZoeSemanticIntent(base)).toThrow();
  });
  it("excludes image actions in video-only mode",()=>{
    const actions=zoeSemanticIntentSchema(true,true,false,false,false).properties.action.enum;
    expect(actions).toContain("generate_video");expect(actions).not.toContain("generate_image");
    expect(()=>parseZoeSemanticIntent({...base,action:"generate_image"},true,[],true,false,[],false,false)).toThrow("BUILD_INTENT_INVALID");
  });
  it("requires all enabled video fields and returns a bounded request",()=>{
    expect(zoeSemanticIntentSchema(true,true).required).toContain("videoPlacement");expect(parseZoeSemanticIntent(base,true,[],true).video).toEqual(input().video);
  });
  it("supports only an owner-evidenced image reference",()=>{
    expect(parseZoeSemanticIntent({...base,videoReferenceAssetId:ref},true,[ref],true).video?.referenceAssetId).toBe(ref);
    expect(parseZoeSemanticIntent({...base,videoReferenceAssetId:ref},true,[],true).action).toBe("clarify");
  });
  it("does not execute video on discussion, unsupported runtime or placement",()=>{
    for(const change of [{conversationMode:"discuss"},{runtimeSupport:"unsupported"}])expect(parseZoeSemanticIntent({...base,...change},true,[],true).action).toBe("answer");
    expect(parseZoeSemanticIntent({...base,videoPlacement:"website"},true,[],true).action).toBe("clarify");
  });
  it("rejects unsupported video dimensions, duration, missing placement and empty prompt",()=>{
    for(const change of [{videoAspectRatio:"1:1"},{videoDurationSeconds:15},{videoPlacement:undefined},{videoPrompt:" "}])expect(()=>parseZoeSemanticIntent({...base,...change},true,[],true)).toThrow();
  });
  it("parses only complete assistant job receipts and derives a local path",()=>{
    const text=zoeVideoChatReceipt(id);expect(readZoeVideoChatReceipt("assistant",text,projectId)).toMatchObject({jobId:id,endpoint:"/api/build/projects/project_123/media/video"});
    expect(readZoeVideoChatReceipt("user",text,projectId)).toBeNull();expect(readZoeVideoChatReceipt("assistant",text+"\n",projectId)).toBeNull();expect(readZoeVideoChatReceipt("assistant",text,"../secret")).toBeNull();
  });
  it("never exposes an unconfirmed asset or accepts a foreign job receipt",()=>{
    expect(readZoeVideoResponse({ok:true,job:{id,state:"completed",assetId}},id)).toEqual({id,state:"completed",assetId});
    for(const job of [{id,state:"pending",assetId},{id,state:"completed",assetId:ref},{id:"other",state:"pending"},{id,state:"unknown"}])expect(()=>readZoeVideoResponse({ok:true,job},id)).toThrow();
  });
  it("recovers safe failure codes and rejects invalid browser receipts",()=>{
    expect(readZoeVideoResponse({ok:true,job:{id,state:"failed",failureCode:"resource_exhausted"}},id)).toEqual({id,state:"failed",failureCode:"resource_exhausted"});
    expect(readZoeVideoResponse({ok:true,job:{id,state:"failed"}},id)).toEqual({id,state:"failed"});
    for(const job of [{id,state:"failed",failureCode:"private"},{id,state:"pending",failureCode:"resource_exhausted"}])expect(()=>readZoeVideoResponse({ok:true,job},id)).toThrow();
  });
  it("accepts only safe persisted import-stage receipts",()=>{
    expect(readZoeVideoResponse({ok:true,job:{id,state:"pending",videoImportStage:"saving"}},id)).toEqual({id,state:"pending",videoImportStage:"saving"});
    expect(readZoeVideoResponse({ok:true,job:{id,state:"uncertain",videoImportStage:"validation_blocked"}},id)).toEqual({id,state:"uncertain",videoImportStage:"validation_blocked"});
    for(const job of [{id,state:"pending",videoImportStage:"secret"},{id,state:"completed",assetId,videoImportStage:"saving"}])expect(()=>readZoeVideoResponse({ok:true,job},id)).toThrow();
  });
  it("explains daily video quota without resubmission",async()=>{
    const fetcher=vi.fn<typeof fetch>().mockResolvedValue(Response.json({ok:false,code:"MEDIA_VIDEO_DAILY_LIMIT"},{status:429}));
    await expect(requestZoeChatVideo(input(),fetcher)).rejects.toThrow("daily video generation limit");expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("closes only exact claim-level rejection responses and preserves the server window",async()=>{
    const retryAt="2026-11-29T00:00:00.000Z";
    for(const [code,status] of [["MEDIA_VIDEO_DAILY_LIMIT",429],["MEDIA_VIDEO_ACTIVE_JOB",409]] as const){
      const fetcher=vi.fn<typeof fetch>().mockResolvedValue(Response.json({ok:false,code,retryAt},{status}));
      const error=await requestZoeChatVideo(input(),fetcher).catch(e=>e);
      expect(error).toBeInstanceOf(ZoeVideoDispatchRejected);
      expect(error.rejection).toEqual({jobId:id,code,...(status===429?{retryAt}:{})});
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
  });
  it("closes exact pre-dispatch credit and pricing denials without a pending card",async()=>{
    for(const [code,status] of [["INSUFFICIENT_CREDITS",402],["MEDIA_BILLING_PRICE_NOT_REVIEWED",503]] as const){
      const fetcher=vi.fn<typeof fetch>().mockResolvedValue(Response.json({ok:false,code},{status}));
      const error=await requestZoeChatVideo(input(),fetcher).catch(e=>e);
      expect(error).toBeInstanceOf(ZoeVideoDispatchRejected);
      expect(readZoeVideoChatRejection("assistant",zoeVideoChatRejectionReceipt(error.rejection))).toEqual({jobId:id,code});
      expect(videoChatRejectionMessage(error.rejection)).toContain("No new video generation was started");
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
  });
  it("does not close ambiguous or mismatched responses",async()=>{
    for(const [status,body] of [[429,{ok:false,code:"OTHER"}],[429,{ok:false,code:"MEDIA_PILOT_DAILY_LIMIT"}],[503,{ok:false,code:"MEDIA_VIDEO_DAILY_LIMIT"}],[429,{code:"MEDIA_VIDEO_DAILY_LIMIT"}],[404,{ok:false,code:"MEDIA_GENERATION_DISABLED"}]] as const){
      const fetcher=vi.fn<typeof fetch>().mockResolvedValue(Response.json(body,{status}));
      const error=await requestZoeChatVideo(input(),fetcher).catch(e=>e);
      expect(error).toBeInstanceOf(Error);expect(error).not.toBeInstanceOf(ZoeVideoDispatchRejected);expect(fetcher).toHaveBeenCalledTimes(1);
    }
  });
  it("round trips a scoped append-only rejection and displays the reset time",()=>{
    const rejection={jobId:id,code:"MEDIA_VIDEO_DAILY_LIMIT" as const,retryAt:"2026-11-29T00:00:00.000Z"};
    const text=zoeVideoChatRejectionReceipt(rejection);
    expect(readZoeVideoChatRejection("assistant",text)).toEqual(rejection);
    expect(readZoeVideoChatRejection("user",text)).toBeNull();
    expect(readZoeVideoChatRejection("assistant",text+"\n")).toBeNull();
    expect(readZoeVideoChatRejection("assistant",text.replace("00:00:00","01:00:00"))).toBeNull();
    expect(videoChatRejectionMessage(rejection)).toContain("local time");
    expect(videoChatRejectionMessage(rejection)).not.toContain(id);
  });
  it("recognizes only adjacent legacy daily rejections in the same version",()=>{
    const receipt={role:"assistant",text:zoeVideoChatReceipt(id),savedVersion:55};
    const rejection={role:"assistant",text:"The daily video generation limit has been reached. No new generation was started. Try a new request after the next UTC day begins.",savedVersion:55};
    expect(videoChatRejectionAt([receipt,rejection],1,projectId)).toEqual({jobId:id,code:"MEDIA_VIDEO_DAILY_LIMIT"});
    expect(videoChatRejectionAt([receipt,{...rejection,savedVersion:56}],1,projectId)).toBeNull();
    expect(videoChatRejectionAt([receipt,{role:"user",text:"hello"},rejection],2,projectId)).toBeNull();
    expect(videoChatRejectionAt([receipt,{...rejection,role:"user"}],1,projectId)).toBeNull();
  });
  it("suppresses only the matching earlier polling card after history reload",()=>{
    const other="a1234567-1234-4234-8234-123456789abc";
    const first={role:"assistant",text:zoeVideoChatReceipt(id)};
    const second={role:"assistant",text:zoeVideoChatReceipt(other)};
    const rejection={role:"assistant",text:zoeVideoChatRejectionReceipt({jobId:id,code:"MEDIA_VIDEO_DAILY_LIMIT"})};
    const restored=JSON.parse(JSON.stringify([first,second,rejection]));
    expect(isZoeVideoChatReceiptRejected(restored,0,projectId)).toBe(true);
    expect(isZoeVideoChatReceiptRejected(restored,1,projectId)).toBe(false);
    expect(isZoeVideoChatReceiptRejected([rejection,first],1,projectId)).toBe(false);
    expect(isZoeVideoChatReceiptRejected([first,{...rejection,role:"user"}],0,projectId)).toBe(false);
  });
  it("dispatches once with the original logical identity and exact reference",async()=>{
    const fetcher=vi.fn<typeof fetch>().mockResolvedValue(pending());const request=input();const video={...request.video,referenceAssetId:ref};
    expect(await requestZoeChatVideo({...request,video},fetcher)).toEqual({id,state:"pending"});expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]?.[0]).toBe("/api/build/projects/project_123/media/video");expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({requestId:id,kind:"video",...video,resolution:"720p"});
  });
  it("does not redispatch after a lost response",async()=>{
    const fetcher=vi.fn<typeof fetch>().mockRejectedValue(Error("network"));await expect(requestZoeChatVideo(input(),fetcher)).rejects.toThrow("not confirmed");expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("recovers by GET and only polls the existing job",async()=>{
    const fetcher=vi.fn<typeof fetch>().mockImplementation(async()=>pending());const args={projectId,jobId:id,signal:input().signal};
    await readOrAdvanceZoeVideo({...args,advance:false},fetcher);await readOrAdvanceZoeVideo({...args,advance:true},fetcher);
    expect(fetcher.mock.calls[0]?.[0]).toBe(`/api/build/projects/project_123/media/video?jobId=${id}`);expect(fetcher.mock.calls[0]?.[1]?.method).toBe("GET");
    expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body))).toEqual({kind:"poll",jobId:id});
  });
  it("pauses automatic status checks on denial without treating the job as deleted",async()=>{
    const args={projectId,jobId:id,advance:false,signal:input().signal};
    for(const status of [401,403,404]){
      const fetcher=vi.fn<typeof fetch>().mockResolvedValue(new Response("unavailable",{status}));
      const error=await readOrAdvanceZoeVideo(args,fetcher).catch(e=>e);
      expect(error).toBeInstanceOf(ZoeVideoStatusPaused);
      expect(error.status).toBe(status);expect(error.pilotDisabled).toBe(false);
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(fetcher.mock.calls[0]?.[1]?.method).toBe("GET");
    }
    const disabled=vi.fn<typeof fetch>().mockResolvedValue(Response.json({ok:false,code:"MEDIA_GENERATION_DISABLED"},{status:404}));
    await expect(readOrAdvanceZoeVideo(args,disabled)).rejects.toMatchObject({pilotDisabled:true,status:404});
    const transient=vi.fn<typeof fetch>().mockResolvedValue(new Response("unavailable",{status:503}));
    const error=await readOrAdvanceZoeVideo(args,transient).catch(e=>e);
    expect(error).toBeInstanceOf(Error);expect(error).not.toBeInstanceOf(ZoeVideoStatusPaused);
  });
  it("does not send a canceled start or status request",async()=>{
    const c=new AbortController();c.abort();const fetcher=vi.fn<typeof fetch>();await expect(requestZoeChatVideo({...input(),signal:c.signal},fetcher)).rejects.toThrow();
    await expect(readOrAdvanceZoeVideo({projectId,jobId:id,advance:true,signal:c.signal},fetcher)).rejects.toThrow();expect(fetcher).not.toHaveBeenCalled();
  });
});


describe("credit-funded composer shape",()=>{
  const parse=(value:unknown)=>parseZoeSemanticIntent(value,true,[],true,false,[],false,true,true);
  it.each(["360p","720p"] as const)("preserves %s in the classified and dispatched request",async resolution=>{
    expect(zoeSemanticIntentSchema(true,true,false,false,true,true).required).toContain("videoResolution");
    const video=parse({...base,videoResolution:resolution}).video!;
    expect(video.resolution).toBe(resolution);
    const fetcher=vi.fn<typeof fetch>().mockResolvedValue(pending());
    await requestZoeChatVideo({...input(),video},fetcher);
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).resolution).toBe(resolution);
  });
  it("refuses missing and unknown metered resolution without a fallback",()=>{
    expect(()=>parse(base)).toThrow("BUILD_INTENT_INVALID");
    expect(()=>parse({...base,videoResolution:"1080p"})).toThrow("BUILD_INTENT_INVALID");
  });
  it("does not authorize partial execution of combined media placement",()=>{
    const image={action:"generate_image",pagePath:"none",provider:"",reply:"",conversationMode:"act",runtimeSupport:"not-applicable",imagePrompt:"House",imageAspectRatio:"3:2",imageBackground:"opaque",imageReferenceAssetId:"",imagePlacement:"website"};
    expect(parse(image)).toMatchObject({action:"clarify"});
    expect(parse({...base,videoResolution:"360p",videoPlacement:"website"})).toMatchObject({action:"clarify"});
    expect(zoeSemanticIntentSchema(true,true,false,false,true,true).properties.action.enum).not.toContain("place_image");
    expect(()=>parse({...image,action:"place_image"})).toThrow("BUILD_INTENT_INVALID");
    expect(parse({...image,imagePlacement:"none"})).toMatchObject({action:"generate_image"});
  });
});
