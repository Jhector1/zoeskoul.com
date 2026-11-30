import {beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({read:vi.fn(),budget:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/build-application",()=>({readPrivateBuildMediaVariant:m.read,BUILD_MEDIA_LIMITS:{imageBytes:20971520}}));
vi.mock("./prismaBuildMediaCatalog",()=>({createPrismaBuildMediaCatalog:()=>({ownership:{},catalog:{}})}));
vi.mock("./prismaBuildMediaVariantCatalog",()=>({createPrismaBuildMediaVariantCatalog:()=>({})}));
vi.mock("./cloudflareR2MediaServer",()=>({createZoeBuildPrivateR2ObjectStore:()=>({}),createZoeBuildPrivateR2VariantStore:()=>({})}));
vi.mock("./privateBuildMediaHttp",()=>({requirePrivateMediaReadBudget:m.budget}));
import {readZoeMediaPreviewVariant} from "./zoeMediaPreviewDelivery";
import {parseZoeMediaPreviewReference} from "./zoeMediaPreviewReference";
const assetId="asset_"+"a".repeat(32),sha256="b".repeat(64);
const ref=parseZoeMediaPreviewReference(`__zoebuild_media/v1/${assetId}/video-mobile-v1/${sha256}.mp4`)!;
const input={userId:"owner",buildProjectId:"project",ref,method:"GET" as const};
beforeEach(()=>{vi.resetAllMocks();m.read.mockResolvedValue({variant:{sha256,mimeType:"video/mp4"},bytes:Uint8Array.of(1,2,3,4)});});
describe("preview variant delivery transport",()=>{
  it("returns exact ranges with private opaque-iframe headers and correct scoped read",async()=>{
    const r=await readZoeMediaPreviewVariant({...input,range:"bytes=1-2"});
    expect(r.status).toBe(206);expect(r.headers.get("Content-Range")).toBe("bytes 1-2/4");
    expect(r.headers.get("Access-Control-Allow-Origin")).toBe("*");expect(r.headers.get("Cross-Origin-Resource-Policy")).toBe("cross-origin");
    expect(r.headers.get("Referrer-Policy")).toBe("no-referrer");expect(r.headers.get("Cache-Control")).toContain("private");
    expect([...new Uint8Array(await r.arrayBuffer())]).toEqual([2,3]);
    expect(m.read).toHaveBeenCalledWith(expect.objectContaining({actorUserId:"owner",buildProjectId:"project",assetId,profileId:"video-mobile-v1"}));
    expect(m.budget.mock.invocationCallOrder[0]).toBeLessThan(m.read.mock.invocationCallOrder[0]!);
  });
  it("delivers a cached WebP image through the same private preview boundary",async()=>{
    const imageRef=parseZoeMediaPreviewReference(`__zoebuild_media/v1/${assetId}/image-card-v1/${sha256}.webp`)!;
    m.read.mockResolvedValueOnce({variant:{sha256,mimeType:"image/webp"},bytes:Uint8Array.of(1,2,3,4)});
    const r=await readZoeMediaPreviewVariant({...input,ref:imageRef});
    expect(r.status).toBe(200);expect(r.headers.get("Content-Type")).toBe("image/webp");
    expect(r.headers.get("Cache-Control")).toContain("private");
    expect([...new Uint8Array(await r.arrayBuffer())]).toEqual([1,2,3,4]);
    expect(m.read).toHaveBeenCalledWith(expect.objectContaining({actorUserId:"owner",buildProjectId:"project",assetId,profileId:"image-card-v1"}));
  });
  it("rejects cache misses and changed variant hashes",async()=>{
    m.read.mockResolvedValueOnce(null);await expect(readZoeMediaPreviewVariant(input)).rejects.toThrow("PREVIEW_MEDIA_NOT_FOUND");
    m.read.mockResolvedValueOnce({variant:{sha256:"c".repeat(64),mimeType:"video/mp4"},bytes:Uint8Array.of(1,2,3,4)});
    await expect(readZoeMediaPreviewVariant(input)).rejects.toThrow("PREVIEW_MEDIA_NOT_FOUND");
  });
  it("never reads private storage when budget is denied",async()=>{
    m.budget.mockRejectedValueOnce(Error("rate limited"));await expect(readZoeMediaPreviewVariant(input)).rejects.toThrow("rate limited");expect(m.read).not.toHaveBeenCalled();
  });
});
