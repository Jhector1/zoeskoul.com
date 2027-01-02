import {afterEach,expect,it,vi} from "vitest";
import {profile} from "../src/provider";
import {instructions} from "../src/senders";
vi.mock("server-only",()=>({}));
afterEach(()=>vi.unstubAllEnvs());
it("suggests only an unambiguous matching catalog pair",()=>{
  vi.stubEnv("ZOEMAIL_DIRECTORY_PEER","1");
  vi.stubEnv("ZOEMAIL_SELF_SERVICE","1");
  vi.stubEnv("ZOEMAIL_APPROVED_ACCOUNTS",undefined);
  const pair={imap:"in.example.org",smtp:"out.example.org",port:587};
  const catalog=[{...pair,provider:"network-solutions"}];
  vi.stubEnv("ZOEMAIL_PROVIDER_CATALOG",JSON.stringify(catalog));
  expect(profile("example.org","generic")).toBeNull();
  expect(profile("example.org","network-solutions")).toEqual(pair);
  vi.stubEnv("ZOEMAIL_PROVIDER_CATALOG",JSON.stringify([...catalog,...catalog]));
  expect(profile("example.org","network-solutions")).toBeNull();
});
it("keeps the sender challenge unique and the DNS export tenant scoped",()=>{
  vi.stubEnv("ZOEMAIL_DIRECTORY_PEER","1");
  vi.stubEnv("ZOEMAIL_BUSINESS","mail-alpha");
  vi.stubEnv("ZOEMAIL_SENDER_DNS",JSON.stringify({spf:"v=spf1 -all"}));
  const row={tenantId:"mail-alpha",challenge:"first",email:"sales@example.org",domain:"example.org"};
  expect(instructions(row)[1].value).toBe("v=spf1 -all");
  expect(instructions({...row,tenantId:"mail-beta"})[1].value).toBe("");
  expect(instructions({...row,challenge:"second"})[0]).not.toEqual(instructions(row)[0]);
});
