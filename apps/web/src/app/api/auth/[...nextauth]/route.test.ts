import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {NextRequest} from "next/server";
const m=vi.hoisted(()=>({GET:vi.fn(),POST:vi.fn()}));
vi.mock("@/lib/auth",()=>({handlers:m}));
vi.mock("@/lib/auth/signupContext",()=>({withSignupCallback:(_request:Request,run:()=>unknown)=>run()}));
import {GET,POST} from "./route";
const request=(path:string,method:"GET"|"POST"="GET")=>new NextRequest("https://zoeskoul.com/api/auth/"+path,{method});
beforeEach(()=>{vi.resetAllMocks();vi.stubEnv("NODE_ENV","production");vi.stubEnv("ZOESKOUL_ACCOUNTS_CENTRAL_PROD","true");m.GET.mockResolvedValue(new Response(null,{status:200}));m.POST.mockResolvedValue(new Response(null,{status:200}));});
afterEach(()=>vi.unstubAllEnvs());
describe("central Web Auth.js public boundary",()=>{
  it("closes direct provider, credentials callback and local-only logout bypasses",async()=>{
    for(const path of ["signin/google","callback/google","callback/keycloak","callback/zoe-accounts-exchange","signout"]){
      expect((await GET(request(path))).status).toBe(404);expect((await POST(request(path,"POST"))).status).toBe(404);
    }
    expect(m.GET).not.toHaveBeenCalled();expect(m.POST).not.toHaveBeenCalled();
  });
  it("preserves the browser session and CSRF endpoints",async()=>{
    for(const path of ["session","csrf","providers"])expect((await GET(request(path))).status).toBe(200);
    expect((await POST(request("session","POST"))).status).toBe(200);
  });
  it("retains legacy routes only when central production was not requested",async()=>{
    vi.stubEnv("ZOESKOUL_ACCOUNTS_CENTRAL_PROD","false");expect((await GET(request("callback/google"))).status).toBe(200);
    vi.stubEnv("ZOESKOUL_ACCOUNTS_CENTRAL_PROD","TRUE");expect((await GET(request("callback/google"))).status).toBe(404);
  });
});
