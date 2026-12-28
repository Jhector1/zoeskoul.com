import {describe,expect,it,vi} from "vitest";
vi.mock("server-only",()=>({}));
import {accountsCanonicalRequestUrl,accountsWebsiteRequestAllowed} from "./accountsExchangeProtocol";

const stage={website:"https://zoeskoul.test",accounts:"https://accounts.zoeskoul.test"};
const dev={website:"http://localhost:3000",accounts:"http://127.0.0.1:3005"};
const prod={website:"https://zoeskoul.com",accounts:"https://accounts.zoeskoul.com"};
type Audience="website"|"accounts";
function request(url:string,audience:Audience,overrides:Record<string,string>={}) {
  const host=new URL(stage[audience]).host;
  return new Request(url,{headers:{host,"x-forwarded-host":host,"x-forwarded-proto":"https",...overrides}});
}
describe("canonical Accounts request origin",()=>{
  for(const audience of ["website","accounts"] as const) {
    const port=audience==="website"?3000:3005;
    const host=new URL(stage[audience]).host;
    it(`accepts ${audience} exact external origin`,()=>{
      expect(accountsCanonicalRequestUrl(request(stage[audience]+"/api/auth",audience),stage,audience)?.origin).toBe(stage[audience]);
    });
    for(const bind of ["0.0.0.0","localhost","127.0.0.1","[::]","[::1]"]) {
      it(`normalizes ${audience} ${bind} without changing path or query`,()=>{
        const raw=`https://${bind}:${port}//other.test/path?flow=test`;
        const url=accountsCanonicalRequestUrl(request(raw,audience),stage,audience);
        expect(url?.origin).toBe(stage[audience]);
        expect(url?.pathname).toBe("//other.test/path");
        expect(url?.search).toBe("?flow=test");
      });
    }
    it(`rejects spoofed ${audience} forwarding and hosts`,()=>{
      const raw=`https://0.0.0.0:${port}/api/auth`;
      const cases:Record<string,string>[]=[{host:"evil.test"},{"x-forwarded-host":"evil.test"},{"x-forwarded-host":host+", evil.test"},{"x-forwarded-proto":"http"},{"x-forwarded-proto":"https,http"},{"x-forwarded-port":"80"}];
      for(const headers of cases) {
        expect(accountsCanonicalRequestUrl(request(raw,audience,headers),stage,audience)).toBeNull();
      }
      expect(accountsCanonicalRequestUrl(new Request(raw,{headers:{host}}),stage,audience)).toBeNull();
      expect(accountsCanonicalRequestUrl(request(`http://0.0.0.0:${port}/api/auth`,audience),stage,audience)).toBeNull();
      expect(accountsCanonicalRequestUrl(request(`https://evil.test:${port}/api/auth`,audience),stage,audience)).toBeNull();
      expect(accountsCanonicalRequestUrl(request(`https://0.0.0.0:${audience==="website"?3005:3000}/api/auth`,audience),stage,audience)).toBeNull();
      expect(accountsCanonicalRequestUrl(request(`https://evil.test/api/auth`,audience),stage,audience)).toBeNull();
    });
    it(`does not widen production ${audience} admission`,()=>{
      const h=new URL(prod[audience]).host;
      const headers={host:h,"x-forwarded-host":h,"x-forwarded-proto":"https"};
      expect(accountsCanonicalRequestUrl(new Request(prod[audience]+"/api/auth",{headers}),prod,audience)?.origin).toBe(prod[audience]);
      expect(accountsCanonicalRequestUrl(new Request(`https://0.0.0.0:${port}/api/auth`,{headers}),prod,audience)).toBeNull();
    });
  }
  it("retains the development loopback normalization",()=>{
    const r=new Request("http://localhost:3005/api/auth",{headers:{host:"127.0.0.1:3005"}});
    expect(accountsCanonicalRequestUrl(r,dev,"accounts")?.origin).toBe(dev.accounts);
    expect(accountsWebsiteRequestAllowed(new Request(dev.website+"/api/auth"),dev)).toBe(true);
  });
  it("uses the shared gate for Web",()=>{
    expect(accountsWebsiteRequestAllowed(request("https://0.0.0.0:3000/api/auth","website"),stage)).toBe(true);
  });
});
