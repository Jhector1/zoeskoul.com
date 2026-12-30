import {describe,expect,it} from "vitest";
import {GET} from "./route";
describe("cross-application logout confirmation",()=>{
  it("renders a same-origin POST without trusting a redirect query",async()=>{
    const response=GET(new Request("https://zoeskoul.com/api/auth/logout/confirm?locale=fr&postLogoutRedirect=https://evil.example"));
    expect(response.status).toBe(200);
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
    const html=await response.text();
    expect(html).toContain('method="post" action="/api/auth/logout?locale=fr');
    expect(html).not.toContain("evil.example");
    expect(html).not.toContain("<script");
  });
  it("refuses bearer credentials",()=>{
    expect(GET(new Request("https://zoeskoul.com/api/auth/logout/confirm",{headers:{authorization:"Bearer test"}})).status).toBe(403);
  });
});
