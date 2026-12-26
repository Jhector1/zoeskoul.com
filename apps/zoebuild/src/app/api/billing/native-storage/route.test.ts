import {beforeEach,describe,it,expect,vi} from "vitest";
const m=vi.hoisted(()=>({access:vi.fn(),read:vi.fn(),inventory:vi.fn(),db:{}}));
vi.mock("@/lib/build/currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:m.access}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:m.db}));
vi.mock("@/lib/build/managedBinaryResource",()=>({readManagedBinaryCapacity:m.read,readNativeStorageInventory:m.inventory,MANAGED_BINARY_RESOURCE:"build_managed_binary_bytes"}));
import {GET} from "./route";
const req=()=>new Request("https://zoebuild.test/api/billing/native-storage?ownerId=other");
beforeEach(()=>{vi.resetAllMocks();m.access.mockResolvedValue({userId:"self"});m.read.mockResolvedValue({accountInitialized:true,capacity:{used:"9007199254740993",state:"reached"}});});
describe("native storage capacity route",()=>{
 it("uses authenticated owner and exact string units",async()=>{const r=await GET(req());expect(r.status).toBe(200);expect(r.headers.get("Cache-Control")).toContain("no-store");expect(m.read).toHaveBeenCalledWith(m.db,"self");expect(m.access).toHaveBeenCalledWith(expect.any(Request),{requireAuthority:true});expect(await r.json()).toMatchObject({resource:"build_managed_binary_bytes",unit:"bytes",capacity:{used:"9007199254740993",state:"reached"},purchasesAvailable:false,cleanupAvailable:false,staleUploadRecoveryAvailable:true});});
 it("does not meter unauthenticated requests",async()=>{m.access.mockResolvedValue({userId:null});expect((await GET(req())).status).toBe(401);expect(m.read).not.toHaveBeenCalled();});
 it("fails closed without presenting stale usage",async()=>{m.read.mockRejectedValueOnce(Error("secret"));expect(await (await GET(req())).json()).toEqual({code:"RESOURCE_CAPACITY_UNAVAILABLE"});m.access.mockRejectedValueOnce(Error("secret"));expect((await GET(req())).status).toBe(503);});
});

describe("explicit retained storage inventory",()=>{
 it("keeps normal polling unchanged and owner-scopes explicit inspection",async()=>{
  await GET(req());expect(m.inventory).not.toHaveBeenCalled();
  m.inventory.mockResolvedValue({accountInitialized:true,capacity:{used:"10"},inventory:{accounting:"observation_only",observedTotalBytes:"20"}});
  const response=await GET(new Request("https://zoebuild.test/api/billing/native-storage?inventory=1&ownerId=other"));
  expect(response.status).toBe(200);expect(m.inventory).toHaveBeenCalledWith(m.db,"self");
  expect(await response.json()).toMatchObject({capacity:{used:"10"},inventory:{accounting:"observation_only",observedTotalBytes:"20"}});
 });
 it("does not observe another account without authentication",async()=>{
  m.access.mockResolvedValue({userId:null});
  expect((await GET(new Request("https://zoebuild.test/api/billing/native-storage?inventory=1"))).status).toBe(401);
  expect(m.inventory).not.toHaveBeenCalled();
 });
 it("does not expose full scans through production polling",async()=>{
  vi.stubEnv("NODE_ENV","production");
  try{
   m.inventory.mockResolvedValue({inventory:{}});
   expect((await GET(new Request("https://zoebuild.test/api/billing/native-storage?inventory=1"))).status).toBe(200);
   expect(m.inventory).toHaveBeenCalledWith(m.db,"self");
   expect((await GET(req())).status).toBe(200);expect(m.read).toHaveBeenCalledWith(m.db,"self");
  }finally{vi.unstubAllEnvs();}
 });
 it("fails closed on inventory failure without leaking internal data",async()=>{
  m.inventory.mockRejectedValue(Error("private object path"));
  const response=await GET(new Request("https://zoebuild.test/api/billing/native-storage?inventory=1"));
  expect(response.status).toBe(503);expect(await response.json()).toEqual({code:"RESOURCE_CAPACITY_UNAVAILABLE"});
 });
});
