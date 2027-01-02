import {beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({access:vi.fn(),delegate:vi.fn(),allowed:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/platform-server/payment",()=>({platformRoute:m.delegate,unavailable:()=>Response.json({code:"PAYMENT_UNAVAILABLE"},{status:503})}));
vi.mock("@/lib/access/currentUserAccess",()=>({getCurrentUserAccess:m.access}));
vi.mock("@/lib/http/appCors",()=>({isAppOriginAllowed:m.allowed,appCorsJson:(_r:Request,b:unknown,i:ResponseInit)=>Response.json(b,i)}));
import {platformRoute} from "./paymentRoute";
import {GET as status} from "@/app/api/billing/status/route";
import {GET as sync} from "@/app/api/billing/platform-sync/route";
const req=()=>new Request("https://zoeskoul.com/api/admin/builder-plans",{headers:{"x-payment-web-user":"forged"}});
beforeEach(()=>{vi.resetAllMocks();m.allowed.mockReturnValue(true);m.delegate.mockResolvedValue(Response.json({ok:true}));});
describe("Web payment gateway",()=>{
  it("forwards the incoming request from both Next billing routes",async()=>{
    m.access.mockResolvedValue({authenticated:true,user:{id:"verified"}});
    for(const [path,get] of [["billing/status",status],["billing/platform-sync",sync]] as const){
      const request=new Request("https://zoeskoul.com/api/"+path);
      await get(request);
      expect(m.delegate).toHaveBeenCalledWith("web",path,request,undefined,"verified");
    }
  });
  it("fails closed without a request before reading a session or delegating",async()=>{
    for(const path of ["billing/status","billing/platform-sync"] as const){
      const result=await platformRoute("web",path,undefined);
      expect(result.status).toBe(503);
      expect(await result.json()).toEqual({code:"PAYMENT_UNAVAILABLE"});
    }
    expect(m.access).not.toHaveBeenCalled();
    expect(m.delegate).not.toHaveBeenCalled();
  });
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
