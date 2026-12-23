import {beforeEach,describe,expect,it,vi} from "vitest";
const f=vi.hoisted(()=>({binding:vi.fn(),authority:vi.fn(),actor:vi.fn(),snapshot:vi.fn(),cookie:vi.fn(),context:vi.fn(),check:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("next/headers",()=>({cookies:vi.fn()}));
vi.mock("@/lib/auth/supportSession",()=>({readSupportContext:f.context,supportCookie:f.cookie}));
vi.mock("@/lib/auth/buildHandoff",()=>({EMPTY_SESSION:{authenticated:false},readBuilderSession:vi.fn(),readBuilderSessionStatus:vi.fn(),SESSION_COOKIE:"session"}));
vi.mock("./zoeDurableGenerationGrant",()=>({durableGenerationBinding:f.binding}));
vi.mock("@zoeskoul/db/zoe-generation-authority",()=>({readGenerationAuthority:f.authority}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{}}));
vi.mock("@/lib/build/buildAccessSnapshot",()=>({loadBuildAccessSnapshot:f.snapshot}));
vi.mock("./quickSupport",()=>({readDurableSupportActor:f.actor}));
import {loadCurrentBuildAccessSnapshot} from "./currentBuildAccess";
const sessionHash="a".repeat(64),actor={userId:"admin",targetId:"customer",sessionHash,reason:"Customer support request"};
const request=new Request("https://zoebuild.invalid/");
function bound(funding="paid",expiresAt=Date.now()+60000){return {scope:{userId:"customer",projectId:"project"},grant:{sessionHash,funding,expiresAt},ownership:{check:f.check}};}
beforeEach(()=>{vi.resetAllMocks();f.check.mockResolvedValue(undefined);f.authority.mockResolvedValue("active");f.actor.mockResolvedValue(actor);f.snapshot.mockImplementation(async(id:string)=>({userId:id||null,entitlements:id?[{}]:[]}));f.binding.mockReturnValue(bound());});
describe("one delegated access boundary",()=>{
 it("retains the exact admin actor in durable AI and matches interactive access",async()=>{
  const recovered=await loadCurrentBuildAccessSnapshot(request);
  expect(f.actor).toHaveBeenCalledWith({},"customer",sessionHash);expect(f.check).toHaveBeenCalledTimes(2);
  f.binding.mockReturnValue(undefined);f.cookie.mockResolvedValue("support");f.context.mockResolvedValue({targetId:"customer",actorId:"admin",reason:actor.reason,sessionHash});
  expect(await loadCurrentBuildAccessSnapshot(request)).toEqual(recovered);expect(recovered.supportActor).toEqual(actor);
 });
 it("keeps support identity in the free generation lane too",async()=>{f.binding.mockReturnValue(bound("free_generation"));f.snapshot.mockResolvedValue({userId:"customer",entitlements:[]});expect((await loadCurrentBuildAccessSnapshot(request)).supportActor).toEqual(actor);});
 it("does not attach a support actor to an ordinary customer",async()=>{f.actor.mockResolvedValue(undefined);expect((await loadCurrentBuildAccessSnapshot(request)).supportActor).toBeUndefined();});
 it("denies revoked, expired or funding-changed grants before reconstructing identity",async()=>{
  f.authority.mockResolvedValueOnce("revoked");expect((await loadCurrentBuildAccessSnapshot(request)).userId).toBeNull();
  f.binding.mockReturnValueOnce(bound("paid",Date.now()-1));expect((await loadCurrentBuildAccessSnapshot(request)).userId).toBeNull();
  f.binding.mockReturnValueOnce(bound("free_generation"));expect((await loadCurrentBuildAccessSnapshot(request)).userId).toBeNull();expect(f.actor).not.toHaveBeenCalled();
 });
 it("never falls back to customer identity when the delegated actor fails revalidation",async()=>{f.actor.mockRejectedValue(new Error("SUPPORT_ACCESS_DENIED"));await expect(loadCurrentBuildAccessSnapshot(request)).rejects.toThrow("SUPPORT_ACCESS_DENIED");});
});
