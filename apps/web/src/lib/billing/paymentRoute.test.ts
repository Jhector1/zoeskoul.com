import {beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({access:vi.fn(),delegate:vi.fn(),allowed:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/platform-server/payment",()=>({platformRoute:m.delegate}));
vi.mock("@/lib/access/currentUserAccess",()=>({getCurrentUserAccess:m.access}));
vi.mock("@/lib/http/appCors",()=>({isAppOriginAllowed:m.allowed,appCorsJson:(_r:Request,b:unknown,i:ResponseInit)=>Response.json(b,i)}));
import {platformRoute} from "./paymentRoute";
const req=()=>new Request("https://zoeskoul.com/api/admin/builder-plans",{headers:{"x-payment-web-user":"forged"}});
beforeEach(()=>{vi.resetAllMocks();m.allowed.mockReturnValue(true);m.delegate.mockResolvedValue(Response.json({ok:true}));});
describe("Web payment gateway",()=>{
  it("delegates only the canonical verified user",async()=>{
    m.access.mockResolvedValue({authenticated:true,user:{id:"verified"}});
    const r=req();await platformRoute("web","admin/builder-plans",r);
    expect(m.delegate).toHaveBeenCalledWith("web","admin/builder-plans",r,undefined,"verified");
  });
  it("does not elevate anonymous sessions",async()=>{
    m.access.mockResolvedValue({authenticated:false,user:null});
    const r=req();await platformRoute("web","admin/builder-plans",r);
    expect(m.delegate).toHaveBeenCalledWith("web","admin/builder-plans",r,undefined,undefined);
  });
  it("blocks foreign origins and unavailable session authority",async()=>{
    m.allowed.mockReturnValueOnce(false);
    expect((await platformRoute("web","admin/builder-plans",req())).status).toBe(403);
    m.access.mockRejectedValueOnce(Error("offline"));
    expect((await platformRoute("web","admin/builder-plans",req())).status).toBe(503);
    expect(m.delegate).not.toHaveBeenCalled();
  });
  it("does not resolve a browser identity for service callbacks",async()=>{
    for(const path of ["stripe/webhook","billing/zoebuild-ai-credits"] as const)await platformRoute("web",path,req());
    expect(m.access).not.toHaveBeenCalled();
    expect(m.delegate).toHaveBeenCalledTimes(2);
  });
});
