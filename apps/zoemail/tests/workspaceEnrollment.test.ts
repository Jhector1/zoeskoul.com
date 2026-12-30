import {beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({active:vi.fn(),enabled:vi.fn(),access:vi.fn(),query:vi.fn(),tx:vi.fn(),execute:vi.fn(),project:vi.fn()}));
vi.mock("../src/runtimePolicy",()=>({mailActionEnabled:m.enabled}));
vi.mock("../src/commands",()=>({execute:m.execute}));
vi.mock("../src/session",()=>({headers:{"Cache-Control":"private, no-store"}}));
vi.mock("../src/provider",()=>({need:(ok:unknown,message="INVALID_REQUEST")=>{if(!ok)throw Error(message);},digest:()=>"stamp",displayError:(e:Error)=>e.message}));
vi.mock("../src/store",()=>({db:()=>({$transaction:m.tx,$queryRaw:m.query}),access:m.access}));
vi.mock("@zoeskoul/platform-server/mail/policy",()=>({projectAuthority:m.project}));
vi.mock("@zoeskoul/platform-server/auth/browserAuthority",()=>({browserActive:m.active}));
import {workspaceCommand} from "../src/workspaceCommand";
const actor={tenantId:"tenant-a",identity:{userId:"owner-a",authority:{epoch:"11111111-1111-4111-8111-111111111111",expiresAt:Date.now()+60000,browser:"a".repeat(64)}}};
const input={action:"project.enroll",projectId:"build-a",stamp:""};
beforeEach(()=>{vi.resetAllMocks();m.active.mockResolvedValue(true);m.enabled.mockReturnValue(true);m.tx.mockImplementation(async(fn)=>fn({}));m.access.mockResolvedValue({});m.query.mockResolvedValue([{ok:true}]);});
describe("explicit Mail project enrollment",()=>{
  it("uses only the verified actor and server supplied project",async()=>{
    const res=await workspaceCommand(actor,input,"build-a");
    expect(await res.json()).toEqual({result:{projectId:"build-a",enrolled:true},stamp:""});
    expect(m.query).toHaveBeenCalledWith(expect.anything(),"tenant-a","owner-a",actor.identity.authority.epoch,"build-a");
    expect(m.execute).not.toHaveBeenCalled();expect(m.project).not.toHaveBeenCalled();
  });
  it("rejects missing project, substitution, authority injection and stale stamps",async()=>{
    for(const [raw,project] of [[input,undefined],[input,"build-b"],[{...input,tenantId:"tenant-b"},"build-a"],[{...input,stamp:"old"},"build-a"]] as const){
      await expect(workspaceCommand(actor,raw,project)).rejects.toThrow("MAIL_DENIED");
    }
    expect(m.query).not.toHaveBeenCalled();
  });
  it("preserves the browser, runtime and resource admission gates",async()=>{
    m.active.mockResolvedValueOnce(false);await expect(workspaceCommand(actor,input,"build-a")).rejects.toThrow("MAIL_SESSION_EXPIRED");
    m.enabled.mockReturnValueOnce(false);await expect(workspaceCommand(actor,input,"build-a")).rejects.toThrow("MAIL_DISABLED");
    m.access.mockRejectedValueOnce(Error("MAIL_POLICY_UNAVAILABLE"));await expect(workspaceCommand(actor,input,"build-a")).rejects.toThrow("MAIL_POLICY_UNAVAILABLE");
    expect(m.query).not.toHaveBeenCalled();
  });
  it("never turns an ordinary denied read into enrollment",async()=>{
    m.project.mockRejectedValueOnce(Error("MAIL_DENIED"));
    await expect(workspaceCommand(actor,{action:"list",projectId:"build-a",stamp:""},"build-a")).rejects.toThrow("MAIL_DENIED");
    expect(m.query).not.toHaveBeenCalled();
  });
  it("fails closed when the scoped database routine denies the binding",async()=>{
    m.query.mockResolvedValueOnce([{ok:false}]);await expect(workspaceCommand(actor,input,"build-a")).rejects.toThrow("MAIL_DENIED");
  });
});
