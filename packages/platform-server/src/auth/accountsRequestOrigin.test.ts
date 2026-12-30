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
    it(`admits only the trusted production ${audience} bind transport`,()=>{
      const h=new URL(prod[audience]).host;
      const headers={host:h,"x-forwarded-host":h,"x-forwarded-proto":"https","x-forwarded-port":"443"};
      const raw=`https://0.0.0.0:${port}/api/auth`;
      const check=(url:string,extra:Record<string,string>={})=>accountsCanonicalRequestUrl(new Request(url,{headers:{...headers,...extra}}),prod,audience);
      expect(check(prod[audience]+"/api/auth")?.origin).toBe(prod[audience]);
      for(const bind of ["0.0.0.0","localhost","127.0.0.1","[::]","[::1]"]) {
        const url=check(`https://${bind}:${port}//other.test/path?flow=test`);
        expect(url?.origin).toBe(prod[audience]);
        expect(url?.pathname).toBe("//other.test/path");
        expect(url?.search).toBe("?flow=test");
      }
      const spoofed:Record<string,string>[]=[{host:"evil.test"},{"x-forwarded-host":"evil.test"},{"x-forwarded-host":h+", evil.test"},{"x-forwarded-proto":"http"},{"x-forwarded-proto":"https,http"},{"x-forwarded-port":"80"},{"x-forwarded-port":"443, 443"},{forwarded:"host=evil.test;proto=https"}];
      for(const overrides of spoofed) {
        expect(check(raw,overrides)).toBeNull();
      }
      for(const key of Object.keys(headers)) {
        const missing=new Headers(headers);missing.delete(key);
        expect(accountsCanonicalRequestUrl(new Request(raw,{headers:missing}),prod,audience)).toBeNull();
      }
      for(const url of [`http://0.0.0.0:${port}/api/auth`,`https://evil.test:${port}/api/auth`,`https://0.0.0.0:${audience==="website"?3005:3000}/api/auth`,"https://localhost/api/auth",raw+"#fragment"])expect(check(url)).toBeNull();
      expect(accountsCanonicalRequestUrl(new Request(raw,{headers}),stage,audience)).toBeNull();
      if(audience==="website")expect(accountsWebsiteRequestAllowed(new Request(raw,{headers}),prod)).toBe(true);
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
