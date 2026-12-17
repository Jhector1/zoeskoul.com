import {parseBrowserFailureObservation} from "./browserFunctionalChecks";
import {describe,it,expect} from "vitest";
import {parseBrowserFunctionalChecks,parseTrustedBuildJobRequest,parseDetachedTanstackBuildRequest} from "./index";
const plan=[{op:"navigate",path:"/products/sample"},{op:"click",role:"button",name:"Add to bag"},{op:"assert-text",text:"Bag 1"}] as const;
const request={protocolVersion:1,operation:"production-build",buildProjectId:"fixture",sourceVersion:1,stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",files:[{path:"package.json",content:"{}"},{path:"pnpm-lock.yaml",content:"lockfileVersion: 9.0"}]} as const;
describe("bounded browser interaction contract",()=>{
 it("normalizes the exact plan, preserves it in inline and detached build requests",()=>{
   expect(parseBrowserFunctionalChecks(plan)).toEqual(plan);
   expect(parseTrustedBuildJobRequest({...request,browserChecks:plan})).toMatchObject({browserChecks:plan});
   expect(parseDetachedTanstackBuildRequest({...request,transport:"detached-media-v1",binaryManifest:[],browserChecks:plan})).toMatchObject({browserChecks:plan});
 });
 it("rejects network targets, arbitrary selectors/scripts and plans without assertions",()=>{
   for(const path of ["https://other.invalid/","//other.invalid","/../secret","/%2e%2e","/api/health","/_serverFn/test","/__zoe_verification_host__","/a?x=1","/foo\n"])
     expect(()=>parseBrowserFunctionalChecks([{op:"navigate",path},plan[2]])).toThrow();
   for(const bad of [[],[plan[0]],Array(17).fill(plan[2]),[{op:"evaluate",script:"fetch('/api')"},plan[2]],[{...plan[1],selector:"#anything"},plan[2]],[{op:"fill",label:"Name",value:"a".repeat(257)},plan[2]]])
     expect(()=>parseBrowserFunctionalChecks(bad)).toThrow();
   expect(()=>parseTrustedBuildJobRequest({...request,operation:"dependency-lock-bootstrap",browserChecks:plan})).toThrow();
   expect(()=>parseTrustedBuildJobRequest({...request,stackId:"react-vite-v1",browserChecks:plan})).toThrow();
 });
});

it("accepts exact accessible role assertions without loosening other browser checks",()=>{
 const checks=[plan[0],{op:"assert-role",role:"link",name:"Shopping bag, 1 items"}] as const;
 expect(parseBrowserFunctionalChecks(checks)).toEqual(checks);
 expect(parseTrustedBuildJobRequest({...request,browserChecks:checks})).toMatchObject({browserChecks:checks});
 expect(parseDetachedTanstackBuildRequest({...request,transport:"detached-media-v1",binaryManifest:[],browserChecks:checks})).toMatchObject({browserChecks:checks});
 for(const bad of [{...checks[1],selector:"#bag"},{...checks[1],role:"generic"},{...checks[1],name:""},{...checks[1],name:"x".repeat(161)}])
   expect(()=>parseBrowserFunctionalChecks([checks[0],bad])).toThrow();
});

 it("parses only bounded source-free browser failure observations",()=>{
 const obs={route:"/purchasing",cookieCount:1,pendingRpc:0,rpcResponses:3,postSuccess:1,postFailure:0,lastRpcStatus:200};
 expect(parseBrowserFailureObservation(obs)).toEqual(obs);
 for(const change of [{route:"https://outside.invalid"},{route:"/purchasing?token=secret"},{cookie:"secret"},{postSuccess:4},{cookieCount:193},{lastRpcStatus:99},{pendingRpc:-1}])expect(parseBrowserFailureObservation({...obs,...change})).toBeNull();
 });
