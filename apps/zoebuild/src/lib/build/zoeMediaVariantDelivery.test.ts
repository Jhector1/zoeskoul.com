import {beforeEach,describe,expect,it,vi} from "vitest";
const f=vi.hoisted(()=>({authorize:vi.fn(),budget:vi.fn(),read:vi.fn(),profile:vi.fn()}));
vi.mock("@zoeskoul/build-application",()=>({readPrivateBuildMediaVariant:f.read,buildMediaOptimizationProfile:f.profile,BUILD_MEDIA_LIMITS:{imageBytes:20971520},BuildMediaStorageError:class extends Error{}}));
vi.mock("@/lib/build/privateBuildMediaHttp",()=>({requirePrivateMediaProject:f.authorize,requirePrivateMediaReadBudget:f.budget,mediaJson:(_id:string,b:unknown,status=200)=>Response.json(b,{status}),handleMediaError:(_id:string,e:{status?:number})=>Response.json({ok:false},{status:e.status??503})}));
vi.mock("@/lib/build/cloudflareR2MediaServer",()=>({createZoeBuildPrivateR2ObjectStore:()=>({}),createZoeBuildPrivateR2VariantStore:()=>({})}));
vi.mock("@/lib/build/prismaBuildMediaVariantCatalog",()=>({createPrismaBuildMediaVariantCatalog:()=>({})}));
import {GET,HEAD} from "../../app/api/build/projects/[buildProjectId]/media/[assetId]/variants/[profileId]/route";
const assetId="asset_0123456789abcdef0123456789abcdef",buildProjectId="project_test",profileId="video-mobile-v1";
const ctx={params:Promise.resolve({assetId,buildProjectId,profileId})};
const url="https://test.invalid/media";
beforeEach(()=>{vi.resetAllMocks();f.authorize.mockResolvedValue({userId:"owner_test",scope:{buildProjectId},bound:{ownership:{},catalog:{}}});f.read.mockResolvedValue({variant:{mimeType:"video/mp4"},bytes:Uint8Array.of(1,2,3,4)});});
describe("authenticated private variant delivery",()=>{
  it("checks authority and budget before accessing scoped storage",async()=>{const r=await GET(new Request(url,{headers:{range:"bytes=1-2"}}),ctx);expect(r.status).toBe(206);expect([...new Uint8Array(await r.arrayBuffer())]).toEqual([2,3]);expect(f.authorize.mock.invocationCallOrder[0]).toBeLessThan(f.budget.mock.invocationCallOrder[0]!);expect(f.budget.mock.invocationCallOrder[0]).toBeLessThan(f.read.mock.invocationCallOrder[0]!);expect(f.read).toHaveBeenCalledWith(expect.objectContaining({actorUserId:"owner_test",buildProjectId,assetId,profileId}));});
  it("does not read storage for rejected owners or exhausted budgets",async()=>{f.authorize.mockRejectedValueOnce({status:404});expect((await GET(new Request(url),ctx)).status).toBe(404);f.budget.mockRejectedValueOnce({status:429});expect((await GET(new Request(url),ctx)).status).toBe(429);expect(f.read).not.toHaveBeenCalled();});
  it("returns 404 on cache miss without starting work",async()=>{f.read.mockResolvedValue(null);expect((await GET(new Request(url),ctx)).status).toBe(404);});
  it("rejects invalid profiles before reading bytes",async()=>{f.profile.mockImplementationOnce(()=>{throw {status:400};});expect((await GET(new Request(url),ctx)).status).toBe(400);expect(f.read).not.toHaveBeenCalled();});
  it("returns HEAD without a response body",async()=>{const r=await HEAD(new Request(url,{method:"HEAD"}),ctx);expect(r.status).toBe(200);expect(r.headers.get("Content-Length")).toBe("4");expect((await r.arrayBuffer()).byteLength).toBe(0);});
});
