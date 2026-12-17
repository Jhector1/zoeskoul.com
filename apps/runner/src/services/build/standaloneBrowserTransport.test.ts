import { describe,expect,it,vi } from "vitest";
vi.mock("../docker/dockerClient.js",()=>({docker:{}}));
vi.mock("./sharedPreviewRegistry.js",()=>({sharedFullStackPreviews:{}}));
vi.mock("./tanstackPreviewDockerTransport.js",()=>({fetchTanstackHttpInsideSandbox:vi.fn()}));
import {parseStandaloneBrowserRequest,parseStandaloneBrowserReply} from "./standaloneBrowserTransport.js";
import {createCandidateBrowserProtocol,createThumbnailProtocol,createCandidateBrowserReader} from "./tanstackPreviewThumbnail.js";
const path="_serverFn/"+"a".repeat(64);
const request={kind:"browser-request",path,method:"POST",accept:"application/json",contentType:"application/json",cookie:"",bodyBase64:Buffer.from('{"data":{"name":"synthetic"}}').toString("base64")};
const reply={id:1,status:200,headers:{"content-type":"application/json","x-tss-serialized":"true"},bodyBase64:"e30=",setCookies:["fixture=synthetic; Path=/; Secure; HttpOnly"]};
describe("standalone browser verification transport",()=>{
 it("requires an explicitly stateful handshake; ordinary protocols reject mutations",()=>{
  for(const create of [createThumbnailProtocol,createCandidateBrowserProtocol]){
   const p=create();p('{"kind":"ready"}');expect(()=>p(JSON.stringify(request))).toThrow();
  }
  const p=createCandidateBrowserProtocol({stateful:true});expect(()=>p(JSON.stringify(request))).toThrow();
  p('{"kind":"ready"}');expect(p(JSON.stringify(request))).toEqual(request);
 });
 it("denies malformed RPC, arbitrary paths, headers and bodies",()=>{
  expect(parseStandaloneBrowserRequest(request)).toEqual(request);
  for(const value of [{...request,path:"api/private"},{...request,path:"../secret"},{...request,path:"https://outside.invalid/"},{...request,path:path+"?payload=x"},{...request,method:"DELETE"},{...request,bodyBase64:"!!!!"},{...request,cookie:"x\r\nAuthorization: y"},{...request,authorization:"secret"},{...request,contentType:"multipart/form-data"}])expect(()=>parseStandaloneBrowserRequest(value)).toThrow();
 });
 it("permits only bounded application response metadata",()=>{
  expect(parseStandaloneBrowserReply(reply).setCookies).toEqual(reply.setCookies);
  for(const value of [{...reply,status:302},{...reply,headers:{...reply.headers,location:"https://outside.invalid"}},{...reply,setCookies:["x\r\ny"]},{...reply,bodyBase64:"????"}])expect(()=>parseStandaloneBrowserReply(value)).toThrow();
 });
 it("requires real compiled asset delivery, planned document, and successful mutation before stateful success",async()=>{
  const js=Buffer.from("export {};").toString("base64"),html=Buffer.from("<html/>").toString("base64");
  const artifact={type:"node-server-bundle",serverOutputPath:"dist/server",assetsOutputPath:"dist/client",entrypoint:"server.js",sha256:"a".repeat(64),totalBytes:10,files:[{path:"client/assets/app.js",encoding:"base64",data:js}]} as const;
  const reader=createCandidateBrowserReader(artifact,async()=>({status:200,headers:{"content-type":"text/javascript"},bodyBase64:js}),[{op:"assert-text",text:"Ready"}],async r=>r.path===""?{status:200,headers:{"content-type":"text/html"},bodyBase64:html,setCookies:[]}:parseStandaloneBrowserReply(reply));
  await reader.statefulRead({kind:"browser-request",method:"GET",path:"",accept:"text/html",contentType:"",cookie:"",bodyBase64:""});
  await reader.read("assets/app.js","*/*");
  expect(()=>reader.verifyTerminal({kind:"verified",functionalSteps:1})).toThrow();
  await reader.statefulRead(parseStandaloneBrowserRequest(request));
  expect(()=>reader.verifyTerminal({kind:"verified",functionalSteps:1})).not.toThrow();
  await expect(reader.statefulRead({kind:"browser-request",method:"GET",path:"unplanned",accept:"text/html",contentType:"",cookie:"",bodyBase64:""})).rejects.toThrow();
 });
});

// Both capabilities use the same protocol and terminal evidence gate.
it("requires independent mutation and commerce-read evidence when both are admitted",async()=>{
 const js=Buffer.from("export {};").toString("base64"),html=Buffer.from("<html/>").toString("base64");
 const artifact={type:"node-server-bundle",serverOutputPath:"dist/server",assetsOutputPath:"dist/client",entrypoint:"server.js",sha256:"a".repeat(64),totalBytes:10,files:[{path:"client/assets/app.js",encoding:"base64",data:js}]} as const;
 const frame={kind:"commerce-read",bodyBase64:Buffer.from('{"method":"products.list","input":{}}').toString("base64")} as const;
 const commerce=async()=>({status:200 as const,contentType:"application/json",bodyBase64:Buffer.from('{"ok":true,"result":[]}').toString("base64")});
 const stateful=async(r:ReturnType<typeof parseStandaloneBrowserRequest>)=>r.path===""?{status:200,headers:{"content-type":"text/html"},bodyBase64:html,setCookies:[]}:parseStandaloneBrowserReply(reply);
 const checks=[{op:"assert-text",text:"Ready"}] as const;
 const make=async()=>{const reader=createCandidateBrowserReader(artifact,async()=>({status:200,headers:{"content-type":"text/javascript"},bodyBase64:js}),checks,stateful,commerce);
  await reader.statefulRead({kind:"browser-request",method:"GET",path:"",accept:"text/html",contentType:"",cookie:"",bodyBase64:""});
  await reader.read("assets/app.js","*/*");return reader;};
 const terminal={kind:"verified",functionalSteps:1} as const;
 for(const first of ["commerce","database"]){
  const reader=await make();expect(()=>reader.verifyTerminal(terminal)).toThrow();
  if(first==="commerce")await reader.commerceRead(frame);else await reader.statefulRead(parseStandaloneBrowserRequest(request));
  expect(()=>reader.verifyTerminal(terminal)).toThrow();
  if(first==="commerce")await reader.statefulRead(parseStandaloneBrowserRequest(request));else await reader.commerceRead(frame);
  expect(()=>reader.verifyTerminal(terminal)).not.toThrow();
 }
 for(const capabilities of [{},{stateful:true},{commerce:true},{stateful:true,commerce:true}]){
  const protocol=createCandidateBrowserProtocol(capabilities);protocol('{"kind":"ready"}');
  if("stateful" in capabilities)expect(protocol(JSON.stringify(request))).toEqual(request);else expect(()=>protocol(JSON.stringify(request))).toThrow();
  if("commerce" in capabilities)expect(protocol(JSON.stringify(frame))).toEqual(frame);else expect(()=>protocol(JSON.stringify(frame))).toThrow();
 }
});
