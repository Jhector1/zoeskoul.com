import {describe,expect,it} from "vitest";
import {createHash} from "node:crypto";
import {zoeFrameworkApiReference,zoeFrameworkRepairSubjects} from "./zoeFrameworkApiReference";
import {compactZoeAgentContext} from "./zoeAgentContextWindow";
const manifest={dependencies:{"@tanstack/react-start":"1.169.4","@tanstack/react-router":"1.170.46"}};
const text=JSON.stringify(manifest);
describe("version-matched framework declaration reference",()=>{
 it("delivers actual public builder and handler signatures without claiming candidate attestation",()=>{
  const r=zoeFrameworkApiReference(text)!;
  expect(r.authority).toBe("version-matched-discovery-reference-not-candidate-attestation");
  expect(r.validatorMembers).toEqual(["validator"]);
  expect(r.declarations[0]?.signature).toContain("validator: ValidatorFn");
  expect(r.declarations[0]?.signature).not.toContain("inputValidator:");
  expect(r.declarations[0]?.signature).toContain("ServerFnCtx");
  expect(r.declarations[0]?.signature).toContain("ServerFnReturnType");
  expect(r.declarations[0]?.signature).toContain("ValidateSerializableInput<TRegister, TResponse>");
  expect(r.declarations[0]?.signature).toContain("ServerFnStrictOutput");
  expect(r.declarations.some(d=>d.signature.includes("getCookie"))).toBe(true);
 });
 it("withholds stale, ambiguous or overridden references",()=>{
  for(const candidate of [undefined,"bad",JSON.stringify({dependencies:{...manifest.dependencies,"@tanstack/react-start":"1.170.0"}}),JSON.stringify({...manifest,pnpm:{overrides:{"@tanstack/start-client-core":"1.1.1"}}}),JSON.stringify({...manifest,devDependencies:{"@tanstack/react-start":"1.169.4"}}),JSON.stringify({dependencies:{...manifest.dependencies,"@tanstack/start-client-core":"1.1.1"}})])expect(zoeFrameworkApiReference(candidate)).toBeUndefined();
 });
 it("derives only the direct framework call member at the exact compiler location",()=>{
  const path="src/functions/a.ts";
  const source='import {createServerFn as make} from "@tanstack/react-start";\nexport const f=make({method:"POST"})\n  .inputValidator((v:string)=>v)\n  .handler(async ({data})=>data);';
  const other='import {createServerFn as make} from "other";'+source.slice(source.indexOf("\n"));
  const d={path,code:"TS2339",line:3,column:4};
  const r=zoeFrameworkApiReference(text);
  expect(zoeFrameworkRepairSubjects(r,[d],new Map([[path,{content:source}]]))).toEqual([{path,line:3,column:4,code:"TS2339",sourceMember:"inputValidator",sourceOffset:source.indexOf("inputValidator"),sha256:createHash("sha256").update(source).digest("hex"),sourcePattern:"direct-call-of-imported-createServerFn",observedValidatorMembers:["validator"],authority:"source-derived-and-version-matched-reference-only"}]);
  expect(zoeFrameworkRepairSubjects(r,[{...d,column:1}],new Map([[path,{content:source}]]))).toEqual([]);
  expect(zoeFrameworkRepairSubjects(r,[d],new Map([[path,{content:other}]]))).toEqual([]);
  expect(zoeFrameworkRepairSubjects(undefined,[d],new Map([[path,{content:source}]]))).toEqual([]);
 });
 it("keeps declaration reference and semantic source subject intact after context compaction",()=>{
  const reference=zoeFrameworkApiReference(text)!;
  const frameworkRepairSubjects=[{path:"src/functions/a.ts",sourceMember:"inputValidator"}];
  const request={system:"test",schemaName:"Agent",responseJsonSchema:{type:"object"},user:JSON.stringify({instruction:"Implement app",frameworkApiReference:reference,frameworkRepairSubjects,stagedFiles:[],observations:[],conversation:[{role:"user",content:"x".repeat(100000)}],prefetchedSources:[]})};
  const compact=compactZoeAgentContext(request,12000)!;
  expect(compact).not.toBeNull();const actual=JSON.parse(compact.user);
  expect(actual.frameworkApiReference).toEqual(reference);expect(actual.frameworkRepairSubjects).toEqual(frameworkRepairSubjects);
 });
});
