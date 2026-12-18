import {describe,expect,it} from "vitest";
import {externalPreviewAdmissionDocument,externalPreviewOpenAction,isExternalPreviewRoute,parseExternalPreviewOpenForm} from "./reactPreviewExternalTab";
const root="https://p-aa-aaaaaaaaaa.preview.test/",token="dpa1."+"a".repeat(43);
const input={documentUrl:root,expectedRoot:root,admissionUrl:root+".well-known/zoebuild/admit",challengeToken:token,nonce:"b".repeat(32)};
describe("external native preview admission",()=>{
 it("accepts bounded internal routes and rejects credentials, redirects and reserved routes",()=>{
  expect(isExternalPreviewRoute("/products/stock")).toBe(true);
  for(const path of ["//evil.test","/../private","/_zoebuild_internal/x","/a?token=abc","/a%2fb","https://evil.test","/"+"a".repeat(512)])expect(isExternalPreviewRoute(path)).toBe(false);
 });
 it("binds only one exact saved revision and route",()=>{
  expect(parseExternalPreviewOpenForm("sourceVersion=2&path=%2Fproducts")).toEqual({sourceVersion:2,requestedPath:"/products"});
  for(const body of ["sourceVersion=0&path=%2F","sourceVersion=01&path=%2F","sourceVersion=9999999999999999&path=%2F","sourceVersion=2&path=%2F&path=%2Fother","sourceVersion=2&path=%2F&token=x","sourceVersion=2&path=%2F%2Fevil.test"])expect(parseExternalPreviewOpenForm(body)).toBeNull();
 });
 it("uses an editor-only credential-free action",()=>{
  expect(externalPreviewOpenAction("project_1","preview_11111111-1111-4111-8111-111111111111")).toBe("/api/build/projects/project_1/preview/preview_11111111-1111-4111-8111-111111111111/development/open");
  expect(externalPreviewOpenAction("../evil","preview_11111111-1111-4111-8111-111111111111")).toBeUndefined();
 });
 it("submits a fresh challenge only in the body to the exact trusted origin",async()=>{
  const response=externalPreviewAdmissionDocument(input),html=await response.text();
  expect(response.headers.get("cache-control")).toContain("no-store");expect(response.headers.get("content-security-policy")).toContain("form-action https://p-aa-aaaaaaaaaa.preview.test");
  expect(html).toContain(`method="post" action="${input.admissionUrl}"`);expect(html).toContain(`name="challenge" value="${token}"`);expect(html).not.toContain("?challenge=");
  for(const delta of [{admissionUrl:"https://evil.test/"},{documentUrl:"https://evil.test/"},{challengeToken:'"/><script>'},{nonce:'"/><script>'}])expect(()=>externalPreviewAdmissionDocument({...input,...delta})).toThrow();
 });
});
