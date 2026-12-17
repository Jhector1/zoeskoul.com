import {beforeEach,describe,it,expect,vi} from "vitest";
const m=vi.hoisted(()=>({access:vi.fn(),query:vi.fn()}));
vi.mock("@/lib/build/currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:m.access}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{$queryRaw:m.query}}));
import {GET} from "./route";
const request=()=>new Request("https://zoebuild.test/api/billing/resource-usage?ownerId=foreign");
const row={originalBytes:1200n,originalCount:2n,derivedBytes:400n,derivedCount:1n,pendingIntentBytes:300n,pendingIntentCount:1n};
beforeEach(()=>{
  vi.resetAllMocks();m.access.mockResolvedValue({userId:"self"});
  m.query.mockResolvedValue([row]);
});
describe("authenticated resource observation",()=>{
  it("rejects unauthenticated requests before reading usage",async()=>{
    m.access.mockResolvedValue({userId:null});expect((await GET(request())).status).toBe(401);
    expect(m.query).not.toHaveBeenCalled();
  });
  it("uses authoritative owner scope, parameterizes it, and traverses derivative source ownership",async()=>{
    const response=await GET(request());expect(response.status).toBe(200);
    expect(m.access).toHaveBeenCalledWith(expect.any(Request),{requireAuthority:true});
    expect(m.query).toHaveBeenCalledTimes(1);
    const [parts,...parameters]=m.query.mock.calls[0];
    expect(parameters).toEqual(["self","self","self"]);
    expect(parts.join("")).toContain('v."sourceAssetId"=a.id');
    expect(parts.join("")).toContain('v."sourceSha256"=a.sha256');
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(await response.json()).toMatchObject({status:"partial_observation",media:{originalCatalogBytes:"1200",derivedCatalogBytes:"400",pendingManagedUploadIntentBytes:"300"},billing:{billableUsage:null,allowance:null,purchasesAvailable:false,enforcementActive:false}});
  });
  it("reports empty catalog as zero, not unlimited",async()=>{
    m.query.mockResolvedValue([{originalBytes:0n,originalCount:0n,derivedBytes:0n,derivedCount:0n,pendingIntentBytes:0n,pendingIntentCount:0n}]);
    expect(await (await GET(request())).json()).toMatchObject({media:{originalCatalogBytes:"0",derivedCatalogBytes:"0"},billing:{allowance:null}});
  });
  it("fails closed on authority or storage errors",async()=>{
    m.access.mockRejectedValueOnce(new Error("private"));expect((await GET(request())).status).toBe(503);
    m.query.mockRejectedValueOnce(new Error("private"));const response=await GET(request());
    expect(response.status).toBe(503);expect(await response.json()).toEqual({code:"RESOURCE_USAGE_UNAVAILABLE"});
  });
  it("transports byte sums above the JavaScript safe integer limit exactly",async()=>{
    m.query.mockResolvedValue([{...row,originalBytes:9007199254740993n}]);
    expect(await (await GET(request())).json()).toMatchObject({media:{originalCatalogBytes:"9007199254740993"}});
  });
  it("rejects negative bytes, unexpected numeric representations and unsafe counts",async()=>{
    for(const bad of [{originalBytes:-1n},{derivedBytes:400},{originalCount:9007199254740993n}]){
      m.query.mockResolvedValueOnce([{...row,...bad}]);expect((await GET(request())).status).toBe(503);
    }
  });
});
