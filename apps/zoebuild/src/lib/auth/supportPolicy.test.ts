import {describe,expect,it} from "vitest";
import {supportRouteAllowed} from "./supportPolicy";
describe("delegated workspace route scope",()=>{
  const base="/api/build/projects/project_1";
  it("permits the actual workspace, source, preview, editing and publication",()=>{
    for(const [method,path] of [
      ["GET","/en/projects"],["GET","/en/projects/project_1"],["POST","/api/build/projects/import"],
      ["PATCH",base+"/source"],["POST",base+"/preview/development/start"],
      ["POST",base+"/assistant/submissions"],["POST",base+"/publish"],
      ["POST",base+"/custom-domain"],["POST","/api/auth/support/exit"],["POST","/api/auth/support/extend"],
    ])expect(supportRouteAllowed(method!,path!)).toBe(true);
  });
  it("denies account/billing mutation, commerce credentials, arbitrary internal routes and history deletion",()=>{
    for(const [method,path] of [
      ["GET","/en/billing"],["POST","/api/billing/checkout"],["PUT","/api/profile"],
      ["POST",base+"/commerce/providers/stripe/connection"],["POST",base+"/connectors/foo/authorization"],
      ["POST","/api/internal/build/whatever"],["POST","/api/build/support"],["DELETE",base],
      ["DELETE",base+"/source-history"],["GET",base+"/database-browser"],["GET",base+"/%2e%2e/profile"],
      ["POST","/api/auth/handoff/start"],
    ])expect(supportRouteAllowed(method!,path!)).toBe(false);
  });
});
