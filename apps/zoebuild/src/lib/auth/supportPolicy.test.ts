import {describe,expect,it} from "vitest";
import {supportRouteAllowed} from "./supportPolicy";
describe("delegated workspace route scope",()=>{
  const base="/api/build/projects/project_1";
  it("permits the actual workspace, source, preview, editing and publication",()=>{
    for(const [method,path] of [
      ["GET","/en/projects"],["GET","/en/projects/project_1"],["POST","/api/build/projects/import"],
      ["POST","/api/build/preview-sessions"],["PATCH",base+"/source"],["POST",base+"/preview/development/start"],
      ["POST",base+"/assistant/submissions"],["POST",base+"/publish"],
      ["POST",base+"/custom-domain"],["GET",base+"/database-status"],["GET",base+"/database-browser"],["POST",base+"/database-browser"],["GET",base+"/seo"],["PATCH",base+"/seo"],["POST","/api/auth/support/exit"],["POST","/api/auth/support/extend"],
    ])expect(supportRouteAllowed(method!,path!)).toBe(true);
  });
  it("covers delegated AI, hosting, domain and database operations without granting billing or platform identity",()=>{
    for(const [method,sub] of [["POST","assistant/submissions"],["PATCH","assistant/tasks"],["POST","assistant/verify-build"],["POST","media/generate"],["POST","media/video"],["POST","publish"],["GET","publish/manage"],["POST","publish/manage"],["GET","custom-domain"],["POST","custom-domain"],["GET","database-browser"],["POST","database-browser"]])
      expect(supportRouteAllowed(method!,base+"/"+sub)).toBe(true);
    expect(supportRouteAllowed("POST","/api/billing/checkout")).toBe(false);
    expect(supportRouteAllowed("POST","/api/billing/credit-packs")).toBe(false);
    expect(supportRouteAllowed("GET","/api/internal/admin/readiness")).toBe(false);
  });
  it("allows exact saved-source exports and media reads in support sessions",()=>{
    expect(supportRouteAllowed("POST",base+"/media/source/archive")).toBe(true);
    for(const method of ["GET","HEAD"])expect(supportRouteAllowed(method,base+"/media/source")).toBe(true);
    for(const method of ["GET","HEAD","PATCH","DELETE","PUT","OPTIONS"])
      expect(supportRouteAllowed(method,base+"/media/source/archive")).toBe(false);
    for(const method of ["POST","PATCH","DELETE","PUT","OPTIONS"])
      expect(supportRouteAllowed(method,base+"/media/source")).toBe(false);
    for(const path of [base+"/media/source/archive/extra",base+"/media/source/%61rchive",base+"/media/source/../archive"])
      expect(supportRouteAllowed("POST",path)).toBe(false);
  });
  it("allows only read-only storage capacity in delegated sessions",()=>{
    for(const method of ["GET","HEAD"])expect(supportRouteAllowed(method,"/api/billing/native-storage")).toBe(true);
    for(const method of ["POST","PUT","PATCH","DELETE"])expect(supportRouteAllowed(method,"/api/billing/native-storage")).toBe(false);
    for(const method of ["GET","HEAD","POST"])expect(supportRouteAllowed(method,"/api/billing/native-storage/reclaim")).toBe(false);
  });
  it("allows real encoded Next.js workspace chunks in delegated sessions",()=>{
    const chunk="/_next/static/chunks/app/%5Blocale%5D/projects/%5BbuildProjectId%5D/page-2d7d8e1de0cac19c.js";
    for(const method of ["GET","HEAD"]){
      expect(supportRouteAllowed(method,new URL(chunk,"https://build.zoeskoul.com").pathname)).toBe(true);
      expect(supportRouteAllowed(method,chunk.replace(/%5B/g,"%5b").replace(/%5D/g,"%5d"))).toBe(true);
      expect(supportRouteAllowed(method,"/_next/static/chunks/app/%5B%5B...slug%5D%5D/page.js")).toBe(true);
      expect(supportRouteAllowed(method,"/_next/static/chunks/app/[locale]/layout.js")).toBe(true);
      expect(supportRouteAllowed(method,"/_next/static/css/abc.css")).toBe(true);
    }
    for(const method of ["POST","PATCH","DELETE","OPTIONS"])expect(supportRouteAllowed(method,chunk)).toBe(false);
  });
  it("keeps encoded traversal, API paths and nonstatic routes outside the exception",()=>{
    for(const path of [
      "/_next/static/chunks/%5Blocale%5D/../../api/internal.js",
      "/_next/static/chunks/%5Blocale%5D/%2e%2e/page.js",
      "/_next/static/chunks/%5Blocale%5D/%2fapi/page.js",
      "/_next/static/chunks/%5Blocale%5D/%5capi/page.js",
      "/_next/static/chunks/%255Blocale%255D/page.js",
      "/_next/static/chunks/%5Blocale%5D/%00/page.js",
      "/_next/static/chunks/%5Blocale%5D//page.js",
      "/_next/static/chunks/%5Blocale%5D/page.json",
      "/_next/static/chunks/%5Blocale%5D/page.js?x=1",
      "/_next/data/%5Blocale%5D/page.js",
      "/api/build/projects/%5Bproject%5D/source",
      "/api/internal/build/%5Bproject%5D/page.js",
      "/en/projects/%5Bproject%5D",
    ])expect(supportRouteAllowed("GET",path)).toBe(false);
  });
  it("denies account/billing mutation, commerce credentials, arbitrary internal routes and history deletion",()=>{
    for(const [method,path] of [
      ["GET","/en/billing"],["POST","/api/billing/checkout"],["PUT","/api/profile"],
      ["POST",base+"/commerce/providers/stripe/connection"],["POST",base+"/connectors/foo/authorization"],
      ["POST","/api/internal/build/whatever"],["POST","/api/build/support"],["DELETE",base],
      ["DELETE",base+"/source-history"],["DELETE",base+"/database-browser"],["PATCH",base+"/database-browser"],["POST",base+"/database-browser/internal"],["GET",base+"/%2e%2e/profile"],
      ["POST","/api/auth/handoff/start"],
    ])expect(supportRouteAllowed(method!,path!)).toBe(false);
  });
});
