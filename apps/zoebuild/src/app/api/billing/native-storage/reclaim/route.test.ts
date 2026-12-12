import {describe,it,expect,vi,beforeEach} from "vitest";
const mocks=vi.hoisted(()=>({origin:vi.fn(),access:vi.fn(),reclaim:vi.fn(),store:vi.fn(),db:{}}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:mocks.db}));
vi.mock("@zoeskoul/platform-server/http",()=>({enforceSameOriginPost:mocks.origin}));
vi.mock("@/lib/build/currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:mocks.access}));
vi.mock("@/lib/build/managedBinaryReclamation",()=>({reclaimStaleManagedBinaryUploads:mocks.reclaim}));
vi.mock("@/lib/build/cloudflareR2MediaServer",()=>({createZoeBuildNativeReclamationStore:mocks.store}));
import {POST} from "./route";
const request=()=>new Request("http://localhost:3004/api/billing/native-storage/reclaim?ownerId=other",{method:"POST"});
beforeEach(()=>{vi.resetAllMocks();mocks.origin.mockReturnValue(true);mocks.access.mockResolvedValue({userId:"owner"});mocks.store.mockReturnValue({});mocks.reclaim.mockResolvedValue({reclaimedBytes:"2",reclaimedObjects:1,failedObjects:0,batchLimit:3});});
describe("native storage recovery route",()=>{
 it("rejects cross-origin requests before reading authority",async()=>{mocks.origin.mockReturnValue(false);expect((await POST(request())).status).toBe(403);expect(mocks.access).not.toHaveBeenCalled();});
 it("rejects unauthenticated requests before obtaining the destructive capability",async()=>{mocks.access.mockResolvedValue({userId:null});expect((await POST(request())).status).toBe(401);expect(mocks.store).not.toHaveBeenCalled();});
 it("uses only authenticated scope and returns aggregate counts",async()=>{const result=await POST(request());expect(result.status).toBe(200);expect(mocks.reclaim).toHaveBeenCalledWith(mocks.db,"owner",{});expect(await result.json()).toEqual({reclaimedBytes:"2",reclaimedObjects:1,failedObjects:0,batchLimit:3});});
 it("does not leak provider details on a failure",async()=>{mocks.reclaim.mockRejectedValue(Error("private key"));const result=await POST(request());expect(result.status).toBe(503);expect(await result.json()).toEqual({code:"RESOURCE_RECLAIM_UNAVAILABLE"});});
});
