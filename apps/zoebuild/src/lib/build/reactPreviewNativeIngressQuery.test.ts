import {afterEach,describe,expect,it,vi} from "vitest";
import {NextRequest} from "next/server";
import {proxy} from "../../proxy";
import {nativePreviewApplicationOrigin} from "./reactPreviewApplicationOrigin";

afterEach(()=>vi.unstubAllEnvs());

describe("native ingress request target",()=>{
  it("keeps the editor available with native framing disabled when preview origin is not admitted",()=>{
    vi.stubEnv("NODE_ENV","production");
    vi.stubEnv("ZOEBUILD_EDITOR_ORIGIN","https://build.zoeskoul.com");
    vi.stubEnv("ZOEBUILD_APPLICATION_PREVIEW_ORIGIN","");
    const response=proxy(new NextRequest("https://build.zoeskoul.com/en/projects",{headers:{
      host:"build.zoeskoul.com","x-forwarded-host":"build.zoeskoul.com","x-forwarded-proto":"https",
    }}));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toContain("frame-src 'none'");
  });
  it("carries Caddy's exact query independently of the internal Next rewrite",()=>{
    vi.stubEnv("ZOEBUILD_EDITOR_ORIGIN","https://editor.example.com");
    vi.stubEnv("ZOEBUILD_APPLICATION_PREVIEW_ORIGIN","https://preview-example.net");
    const origin=nativePreviewApplicationOrigin("project_1");
    const response=proxy(new NextRequest(`${origin}/src/styles.css?url=&import=`,{headers:{
      host:new URL(origin).hostname,
      "x-zoebuild-original-target":"/src/styles.css?url&import&t=1",
      "x-zoebuild-native-preview-search":"?foreign=1",
    }}));
    expect(response.headers.get("x-middleware-request-x-zoebuild-native-preview-search")).toBe("?url&import&t=1");
    expect(response.headers.get("x-middleware-request-x-zoebuild-native-preview-path")).toBe("/src/styles.css");
    expect(response.headers.get("x-middleware-rewrite")).toBe(`${origin}/api/internal/build/application-preview/project_1`);
  });
});
