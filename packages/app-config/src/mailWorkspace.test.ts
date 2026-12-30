import {describe,it,expect} from "vitest";
import {mailApplication} from "./mailApplication";
import {mailApplication as accountsMailApplication} from "./accounts";
import {mailWorkspaceGateway,mailWorkspaceServicePath,mailApplicationRequestAllowed} from "./mail";
const local={NODE_ENV:"development",ZOEMAIL_WORKSPACE_ENABLED:"1",ZOEMAIL_WORKSPACE_SECRET:"a".repeat(64)};
describe("private mail workspace transport",()=>{
 it("shares a single public Mail identity with Accounts",()=>{
  expect(accountsMailApplication).toBe(mailApplication);
 });
 it("needs explicit opt-in and a separate secret; production remains closed",()=>{
  expect(mailWorkspaceGateway(local)?.origin).toBe("http://127.0.0.1:3006");
  expect(mailWorkspaceGateway({...local,ZOEMAIL_WORKSPACE_ENABLED:"0"})).toBeNull();
  expect(mailWorkspaceGateway({...local,AUTH_SECRET:local.ZOEMAIL_WORKSPACE_SECRET})).toBeNull();
  expect(mailWorkspaceGateway({...local,NODE_ENV:"production"})).toBeNull();
 });
 it("rejects browser and forwarding authority on the private route",()=>{
  const gateway=mailWorkspaceGateway(local)!;
  const request=(headers:Record<string,string>={})=>new Request(gateway.origin+mailWorkspaceServicePath,{method:"POST",headers:{host:"127.0.0.1:3006","content-type":"application/json",...headers},body:"{}"});
  expect(mailApplicationRequestAllowed(request(),gateway,mailWorkspaceServicePath)).toBe(true);
  for(const headers of ([{origin:"https://web.invalid"},{cookie:"id=1"},{authorization:"Bearer x"},{"x-forwarded-host":"public.invalid"},{"x-forwarded-proto":"https"}] as Record<string,string>[]))expect(mailApplicationRequestAllowed(request(headers),gateway,mailWorkspaceServicePath)).toBe(false);
 });
});
