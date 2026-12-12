import {describe,expect,it,vi} from "vitest";
import {parseZoeSemanticIntent,zoeSemanticIntentSchema} from "./zoeSemanticIntent";
import {requestZoeChatImage} from "./zoeChatImageGeneration";
const input={action:"generate_image",pagePath:"none",provider:"",reply:"",conversationMode:"act",runtimeSupport:"not-applicable",imagePrompt:"A house",imageAspectRatio:"3:2",imageBackground:"opaque"};
const requestId="12345678-1234-4123-8123-123456789abc";
const assetId="asset_12345678123441238123123456789abc";
const request=()=>({projectId:"project_123",requestId,image:{prompt:"A house",aspectRatio:"3:2" as const,background:"opaque" as const},signal:new AbortController().signal});
const completed=()=>Response.json({ok:true,job:{id:requestId,state:"completed",assetId}});
describe("chat-only image generation",()=>{
  it("keeps the original schema and parser in disabled mode",()=>{
    expect(zoeSemanticIntentSchema().properties.action.enum).not.toContain("generate_image");
    expect(()=>parseZoeSemanticIntent(input)).toThrow("BUILD_INTENT_INVALID");
  });
  it("accepts model-selected visual parameters in enabled mode",()=>{
    expect(zoeSemanticIntentSchema(true).properties.action.enum).toContain("generate_image");
    expect(parseZoeSemanticIntent(input,true).image).toEqual(request().image);
  });
  it("cannot generate from a discussion or unsupported runtime",()=>{
    expect(parseZoeSemanticIntent({...input,conversationMode:"discuss"},true).action).toBe("answer");
    expect(parseZoeSemanticIntent({...input,runtimeSupport:"unsupported"},true).action).toBe("answer");
  });
  it("rejects malformed visual parameters and unavailable video intent",()=>{
    expect(()=>parseZoeSemanticIntent({...input,imageAspectRatio:"bad"},true)).toThrow();
    expect(()=>parseZoeSemanticIntent({...input,imagePrompt:""},true)).toThrow();
    expect(()=>parseZoeSemanticIntent({...input,action:"generate_video"},true)).toThrow("BUILD_INTENT_INVALID");
    expect(zoeSemanticIntentSchema(true).properties.action.enum).not.toContain("generate_video");
  });
  it("uses the same attempt identity and fixed low quality in one POST",async()=>{
    const fetcher=vi.fn<typeof fetch>().mockResolvedValue(completed());
    expect(await requestZoeChatImage(request(),fetcher)).toBe(assetId);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toBe("/api/build/projects/project_123/media/generate");
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({requestId,kind:"image",...request().image,quality:"low"});
  });
  it("distinguishes credit shortage and unreviewed prices from ambiguous dispatch",async()=>{
    const shortage=vi.fn<typeof fetch>().mockResolvedValue(Response.json({ok:false,code:"INSUFFICIENT_CREDITS"},{status:402}));
    await expect(requestZoeChatImage(request(),shortage)).rejects.toMatchObject({code:"INSUFFICIENT_CREDITS"});
    const price=vi.fn<typeof fetch>().mockResolvedValue(Response.json({ok:false,code:"MEDIA_BILLING_PRICE_NOT_REVIEWED"},{status:503}));
    await expect(requestZoeChatImage(request(),price)).rejects.toThrow("No new image generation was started");
    expect(shortage).toHaveBeenCalledTimes(1);expect(price).toHaveBeenCalledTimes(1);
  });
  it("rejects an incorrect receipt, without retry",async()=>{
    const fetcher=vi.fn<typeof fetch>().mockResolvedValue(Response.json({ok:true,job:{id:requestId,state:"completed",assetId:"asset_other"}}));
    await expect(requestZoeChatImage(request(),fetcher)).rejects.toThrow("not confirmed");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("does not retry an ambiguous result or transport failure",async()=>{
    const pending=vi.fn<typeof fetch>().mockResolvedValue(Response.json({ok:true,job:{id:requestId,state:"dispatching"}},{status:202}));
    await expect(requestZoeChatImage(request(),pending)).rejects.toThrow("not confirmed");
    expect(pending).toHaveBeenCalledTimes(1);
    const lost=vi.fn<typeof fetch>().mockRejectedValue(Error("network"));
    await expect(requestZoeChatImage(request(),lost)).rejects.toThrow("not confirmed");
    expect(lost).toHaveBeenCalledTimes(1);
  });
  it("does not send an already stopped request",async()=>{
    const controller=new AbortController();controller.abort();
    const fetcher=vi.fn<typeof fetch>();
    await expect(requestZoeChatImage({...request(),signal:controller.signal},fetcher)).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
