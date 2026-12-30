import {describe,expect,it} from "vitest";
import {mailAiGateway,mailAiServicePath,mailApplicationRequestAllowed} from "./mail";
const env={NODE_ENV:"development",ZOEMAIL_AI_ENABLED:"1",ZOEMAIL_AI_SECRET:"a".repeat(48)};
describe("private metered Mail AI transport",()=>{
  it("shares one fixed endpoint and rejects production or disabled runtime",()=>{
    expect(mailAiGateway(env)?.origin).toBe("http://127.0.0.1:3004");
    expect(mailAiGateway({...env,NODE_ENV:"production"})).toBeNull();
    expect(mailAiGateway({...env,ZOEMAIL_AI_ENABLED:"0"})).toBeNull();
  });
  it("refuses reuse of another application credential",()=>{
    for(const key of ["AUTH_SECRET","NEXTAUTH_SECRET","ZOEMAIL_WORKSPACE_SECRET","ZOEMAIL_GATEWAY_SECRET","ZOESKOUL_BUILD_HANDOFF_SECRET","ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET","ZOEBUILD_FLY_RECEIVER_AUTHORITY_SECRET"])expect(mailAiGateway({...env,[key]:env.ZOEMAIL_AI_SECRET})).toBeNull();
  });
  it("rejects browser and mismatched route authority before a paid call",()=>{
    const gateway=mailAiGateway(env)!;
    const request=(change:Record<string,string>={},path=mailAiServicePath)=>new Request(gateway.origin+path,{method:"POST",headers:{host:"127.0.0.1:3004","content-type":"application/json",...change},body:"{}"});
    expect(mailApplicationRequestAllowed(request(),gateway,mailAiServicePath)).toBe(true);
    const badHeaders:Record<string,string>[]=[{origin:"http://localhost:3004"},{cookie:"x=y"},{authorization:"Bearer x"},{"x-forwarded-host":"public.invalid"},{"content-type":"text/plain"}];
    for(const headers of badHeaders)expect(mailApplicationRequestAllowed(request(headers),gateway,mailAiServicePath)).toBe(false);
    expect(mailApplicationRequestAllowed(request({},"/api/other"),gateway,mailAiServicePath)).toBe(false);
  });
});
