import { describe, expect, it } from "vitest";
import { assertAiJsonInputEnvelope, type AiJsonRequest } from "@zoeskoul/ai-json";
import { compactZoeAgentContext, generateZoeAgentStepWithContextRecovery, standaloneCompilerRepairSourcePages, declaredZoeDependencyVersions, standaloneRepairReadCoverage, standaloneRepairReadAlreadyReturned } from "./zoeAgentContextWindow";
import { diagnoseZoeEditFailure } from "./zoeEditFailureDiagnostic";

const failure = (name: string, code: string) => Object.assign(new Error("private diagnostic"), {name, code});
const fixture = (): AiJsonRequest => ({system:"Original trusted system",schemaName:"Agent",responseJsonSchema:{type:"object"},
  user: JSON.stringify({instruction:"Build complete store",project:{sourceVersion:2},capabilityEvidence:{allowed:true},
    conversation:[{role:"user",content:"Original decisions"}],fullyReadPaths:["src/data/catalog.ts"],
    stagedPaths:["src/data/catalog.ts"],stagedFiles:[{path:"src/data/catalog.ts",create:true,characters:80000}],
    currentStagedSources:[{path:"src/data/catalog.ts",create:true,content:"🛍️\\\"\n".repeat(15000),nextOffset:null}],
    prefetchedSources:[],observations:[{action:"candidate-build-rejected",arguments:{draftSha256:"a".repeat(64)},response:{diagnostics:[{code:"TS2322",path:"src/data/catalog.ts"}]}},
      {action:"read",arguments:{path:"src/data/base.ts"},response:{path:"src/data/base.ts",offset:100,totalCharacters:100000,content:"x".repeat(80000),nextOffset:80100}}]})});

describe("adaptive agent model context", () => {
  it("recovers from the actual complete-envelope guard at the same ordinal, without changing the task",async()=>{
    const request=fixture();const original=request.user;let dispatches=0;const ordinals:number[]=[];const accepted:AiJsonRequest[]=[];
    const result=await generateZoeAgentStepWithContextRecovery(request,37,async(candidate,step)=>{
      ordinals.push(step);
      assertAiJsonInputEnvelope(candidate,64*1024);
      dispatches++;accepted.push(candidate);return {text:"ok"};
    });
    expect(result.text).toBe("ok");expect(dispatches).toBe(1);expect(ordinals.length).toBeGreaterThan(1);expect(new Set(ordinals)).toEqual(new Set([37]));
    expect(request.user).toBe(original);expect(accepted[0]!.system).toBe(request.system);expect(accepted[0]!.responseJsonSchema).toEqual(request.responseJsonSchema);
    const context=JSON.parse(accepted[0]!.user);const previous=JSON.parse(original);
    expect(context.instruction).toBe(previous.instruction);expect(context.stagedFiles).toEqual(previous.stagedFiles);
    expect(context.fullyReadPaths).toEqual(previous.fullyReadPaths);expect(context.capabilityEvidence).toEqual(previous.capabilityEvidence);
    expect(context.observations).toContainEqual(previous.observations[0]);expect(context.contextWindow.compacted).toBe(true);
  });
  it("adapts to the provider-count ceiling, not a guessed token conversion",async()=>{
    const request=fixture();const sizes:number[]=[];let dispatches=0;
    await generateZoeAgentStepWithContextRecovery(request,37,async(candidate,step)=>{
      expect(step).toBe(37);sizes.push(Buffer.byteLength(candidate.user));
      if(sizes.at(-1)!>20000)throw failure("MeteredAiJsonError","AI_METERING_INPUT_CEILING_EXCEEDED");
      dispatches++;return true;
    });
    expect(dispatches).toBe(1);expect(sizes.every((size,index)=>index===0||size<sizes[index-1]!)).toBe(true);
  });
  it("retains an explicit source offset on a shortened observation",()=>{
    const request=fixture();const candidate=compactZoeAgentContext(request,15000)!;
    const response=JSON.parse(candidate.user).observations.find((item:{action:string})=>item.action==="read").response;
    expect(response.contextPage).toBe(true);expect(response.nextOffset).toBe(100+response.content.length);
    expect(response.content.length).toBeLessThan(80000);expect(response.totalCharacters).toBe(100000);
  });
  it("does not retry unknown provider outcomes, held funds or schema corruption",async()=>{
    for(const error of [failure("MeteredAiJsonError","AI_METERING_PROVIDER_OUTCOME_UNKNOWN"),failure("MeteredAiJsonError","AI_METERING_ALREADY_RESERVED"),failure("AiJsonInputEnvelopeError","AI_INPUT_SCHEMA_NON_JSON")]){
      let calls=0;await expect(generateZoeAgentStepWithContextRecovery(fixture(),37,async()=>{calls++;throw error;})).rejects.toBe(error);expect(calls).toBe(1);
    }
  });
  it("keeps the original exact request when it already fits and fails closed when essential context cannot fit",async()=>{
    const request=fixture();await generateZoeAgentStepWithContextRecovery(request,37,async(candidate)=>{expect(candidate).toBe(request);return true;});
    const error=failure("AiJsonInputEnvelopeError","AI_INPUT_PAYLOAD_TOO_LARGE");const essential={...request,user:JSON.stringify({instruction:"x".repeat(80000),observations:[],stagedFiles:[]})};let calls=0;
    await expect(generateZoeAgentStepWithContextRecovery(essential,37,async()=>{calls++;throw error;})).rejects.toBe(error);expect(calls).toBe(1);
    expect(diagnoseZoeEditFailure(error,"agent_inspection")).toEqual({stage:"agent_inspection",reason:"MODEL_INPUT_PREFLIGHT",failureCode:"AI_INPUT_PAYLOAD_TOO_LARGE"});
  });
});

it("packs the complete envelope before billing and prioritizes complete working source over stale reads",async()=>{
  const request=fixture();const context=JSON.parse(request.user);
  context.currentStagedSources=[{path:"src/routes/checkout.tsx",create:true,content:"checkout-source".repeat(120),nextOffset:null},
    {path:"src/lib/cart.tsx",create:true,content:"cart-source".repeat(100),nextOffset:null}];
  context.observations.push({action:"read_staged",arguments:{path:"src/routes/checkout.tsx"},response:{path:"src/routes/checkout.tsx",content:"old".repeat(30000)}});
  const full={...request,user:JSON.stringify(context)};let calls=0;
  await generateZoeAgentStepWithContextRecovery(full,72,async(candidate,step)=>{
    expect(step).toBe(72);calls++;assertAiJsonInputEnvelope(candidate,15000);
    const actual=JSON.parse(candidate.user);
    expect(actual.currentStagedSources).toEqual(context.currentStagedSources);
    expect(actual.observations).toContainEqual(context.observations[0]);
    expect(actual.observations.some((x:{action:string})=>x.action==="read_staged")).toBe(false);
    return true;
  },15000);
  expect(calls).toBe(1);
});


describe("model-requested inspection delivery",()=>{
  function crowdedRequest(action:"read"|"read_many"|"inspect"="read") {
    const request=fixture();const context=JSON.parse(request.user);
    const content="requested-source-".repeat(300);
    const source={path:"src/lib/requested.ts",offset:0,totalCharacters:content.length,content,nextOffset:null};
    context.currentStagedSources=[{path:"src/routes/wishlist.tsx",create:true,content:"working-draft-".repeat(100),nextOffset:null}];
    context.prefetchedSources=[{path:"src/routes/old.tsx",content:"unrelated-prefetch-".repeat(440),totalCharacters:7920},
      {path:source.path,content,totalCharacters:content.length}];
    context.observations=[context.observations[0],{action,arguments:{path:source.path},response:action==="read"?source:
      {reads:action==="inspect"?[source]:[{requestIndex:0,result:source}],remainingPaths:[]}}];
    return {request:{...request,user:JSON.stringify(context)},context,source};
  }
  for(const action of ["read","read_many","inspect"] as const)it(`retains the latest ${action} result before speculative source under a constrained window`,()=>{
    const {request,context}=crowdedRequest(action);
    const packed=compactZoeAgentContext(request,12000)!;
    const actual=JSON.parse(packed.user);
    expect(Buffer.byteLength(packed.user)).toBeLessThanOrEqual(12000);
    expect(actual.currentStagedSources).toEqual(context.currentStagedSources);
    expect(actual.observations).toContainEqual(context.observations[0]);
    expect(actual.observations).toContainEqual(context.observations[1]);
    expect(actual.prefetchedSources.some((item:{path:string;nextOffset?:number})=>item.path==="src/routes/old.tsx"&&item.nextOffset==null)).toBe(false);
    expect(request.user).toBe(JSON.stringify(context));
  });
  it("does not substitute staged text for the latest explicit base read",()=>{
    const {request,context,source}=crowdedRequest();
    context.currentStagedSources=[{path:source.path,create:false,content:"different draft",nextOffset:null}];
    const packed=compactZoeAgentContext({...request,user:JSON.stringify(context)},12000)!;
    const actual=JSON.parse(packed.user);
    expect(actual.currentStagedSources).toEqual(context.currentStagedSources);
    expect(actual.observations).toContainEqual(context.observations[1]);
    expect(actual.prefetchedSources.some((item:{path:string})=>item.path===source.path)).toBe(false);
  });
});

it("delivers requested staged pages and invalid path evidence before unrelated staged source",()=>{
  const request=fixture();const context=JSON.parse(request.user);
  const requested={path:"src/lib/cart.tsx",offset:400,totalCharacters:2000,content:"requested cart source".repeat(30),nextOffset:1030};
  context.currentStagedSources=[{path:"src/styles.css",content:"x".repeat(12000),nextOffset:null}];
  context.prefetchedSources=[{path:"src/other.ts",content:"y".repeat(10000)}];
  context.observations=[context.observations[0],{action:"read_staged",arguments:{path:requested.path},response:requested}];
  const packed=compactZoeAgentContext({...request,user:JSON.stringify(context)},13500)!;
  expect(JSON.parse(packed.user).observations).toContainEqual(context.observations[1]);
  context.observations.push({action:"read_staged",arguments:{path:"src/missing.tsx"},response:{error:"INVALID_PATH"}});
  const invalid=compactZoeAgentContext({...request,user:JSON.stringify(context)},13500)!;
  expect(JSON.parse(invalid.user).observations).toContainEqual(context.observations[2]);
});


it("keeps exact compiler source pages and rejection ahead of large stale chat history",()=>{
  const path="src/functions/service.ts",content="// prefix\n".repeat(300)+"const result = service.missing;\n"+"// end\n".repeat(300);
  const pages=standaloneCompilerRepairSourcePages([{path,line:301,column:24},{path,line:301,column:26}],new Map([[path,{content}]]));
  expect(pages).toHaveLength(1);expect(pages[0]!.offset).toBeGreaterThan(0);
  expect(pages[0]!.content).toContain("service.missing");expect(pages[0]!.content).toBe(content.slice(pages[0]!.offset,pages[0]!.offset+pages[0]!.content.length));
  const request=fixture(),context=JSON.parse(request.user);
  context.observations=[{action:"standalone-compiler-preflight-rejected",arguments:{draftSha256:"a".repeat(64)},response:{diagnostics:[{path,line:301,column:24,code:"TS2339"}]}}];
  context.compilerRepairSourcePages=pages;context.conversation=[{role:"user",content:"old ".repeat(30000)}];
  context.currentStagedSources=[{path,content,nextOffset:null}];
  const packed=compactZoeAgentContext({...request,user:JSON.stringify(context)},12000)!;
  const actual=JSON.parse(packed.user);expect(actual.compilerRepairSourcePages).toEqual(pages);expect(actual.observations).toContainEqual(context.observations[0]);
  expect(actual.currentStagedSources).toEqual(context.currentStagedSources);
  expect(actual.conversation).toEqual([]);
});


it("recomputes a current source view from the learned hint and preserves exact replay packing",async()=>{
  const request=fixture(),budget:{maxUserBytes?:number}={};let attempts=0;const delivered:string[]=[];
  const generate=async(candidate:AiJsonRequest)=>{attempts++;if(Buffer.byteLength(candidate.user)>20000)throw failure("MeteredAiJsonError","AI_METERING_INPUT_CEILING_EXCEEDED");delivered.push(candidate.user);return true;};
  await generateZoeAgentStepWithContextRecovery(request,60,generate,undefined,budget);
  expect(attempts).toBeGreaterThan(1);expect(budget.maxUserBytes).toBeGreaterThan(0);
  const restored=structuredClone(budget),sameOrdinal=structuredClone(budget);
  await generateZoeAgentStepWithContextRecovery(request,61,generate,undefined,restored);
  await generateZoeAgentStepWithContextRecovery(request,61,generate,undefined,sameOrdinal);
  expect(delivered[2]).toBe(delivered[1]);expect(sameOrdinal).toEqual(restored);
  const unknown=failure("MeteredAiJsonError","AI_METERING_PROVIDER_OUTCOME_UNKNOWN"),prior=structuredClone(restored);
  await expect(generateZoeAgentStepWithContextRecovery(request,62,async()=>{throw unknown;},undefined,restored)).rejects.toBe(unknown);
  expect(restored).toEqual(prior);
});

it("delivers smaller compiler targets before the latest large staged read",()=>{
 const request=fixture();const full=JSON.parse(request.user);
 const targets=[{path:"src/functions/auth.ts",content:"a".repeat(2500),nextOffset:null},{path:"src/functions/inventory.ts",content:"b".repeat(9000),nextOffset:null},{path:"src/routes/index.tsx",content:"c".repeat(24000),nextOffset:null}];
 full.compilerRepairSourcePages=[];full.currentStagedSources=targets;full.prefetchedSources=[];
 full.observations=[{action:"standalone-compiler-preflight-rejected",arguments:{draftSha256:"a".repeat(64)},response:{diagnostics:targets.map(x=>({path:x.path,code:"TS2339",line:1,column:1}))}},{action:"read_staged",arguments:{path:targets[2]!.path},response:{path:targets[2]!.path,offset:0,content:targets[2]!.content,nextOffset:null}}];
 const packed=compactZoeAgentContext({...request,user:JSON.stringify(full)},18000)!;
 const visible=JSON.parse(packed.user);
 expect(visible.currentStagedSources).toEqual(expect.arrayContaining(targets.slice(0,2)));
 expect(visible.observations.find((x:{action:string})=>x.action==="read_staged")?.response.content.length).toBeGreaterThan(0);
 expect(Buffer.byteLength(packed.user)).toBeLessThanOrEqual(18000);
});
it("tracks exact returned ranges and discards stale or foreign bytes",()=>{
 const path="src/functions/auth.ts",drafts=new Map([[path,{content:"abcdefghij"}]]);
 const read=(offset:number,content:string)=>({action:"read_staged",response:{path,source:"staged",offset,content}});
 const coverage=standaloneRepairReadCoverage([read(0,"abcd"),read(4,"ef"),read(6,"WRONG")],drafts);
 expect(coverage).toEqual([{path,ranges:[{start:0,end:6}],totalCharacters:10}]);
 expect(standaloneRepairReadAlreadyReturned(coverage,path,1,5)).toBe(true);
 expect(standaloneRepairReadAlreadyReturned(coverage,path,1,6)).toBe(false);
 expect(standaloneRepairReadAlreadyReturned(coverage,path,6,4)).toBe(false);
 expect(standaloneRepairReadAlreadyReturned(coverage,"foreign.ts",0,1)).toBe(false);
});
it("declares pinned source dependency versions without claiming installed APIs or leaking URLs",()=>{
 const value=declaredZoeDependencyVersions(JSON.stringify({packageManager:"pnpm@10.33.0",dependencies:{"@tanstack/react-start":"1.169.4",unsafe:"https://private.example/token",react:"^19.0.0"},scripts:{build:"secret"}}));
 expect(value).toEqual({packageManager:"pnpm@10.33.0",packages:[{name:"@tanstack/react-start",version:"1.169.4",kind:"runtime"},{name:"react",version:null,kind:"runtime"},{name:"unsafe",version:null,kind:"runtime"}]});
 expect(JSON.stringify(value)).not.toContain("private.example");
});


it("delivers whole actionable files before a large route and old chat after a resumed inspection",()=>{
  const request=fixture(), full=JSON.parse(request.user);
  const make=(path:string,content:string,offset=0,totalCharacters=offset+content.length)=>({path,offset,totalCharacters,content,nextOffset:offset+content.length<totalCharacters?offset+content.length:null});
  const route=make("src/routes/index.tsx","route-source\n".repeat(2200),400,40000);
  const schema=make("prisma/schema.prisma","model Product { id String @id }\n".repeat(80));
  const migration=make("prisma/migrations/init/migration.sql","CREATE TABLE test (id text);\n".repeat(50));
  const service=make("src/functions/inventory.functions.ts","export const stock = 13;\n".repeat(45));
  const pages=[route,schema,migration,service];
  full.currentStagedSources=[];full.prefetchedSources=[];
  full.conversation=[{role:"assistant",content:"old discussion ".repeat(550)}];
  full.observations=Array.from({length:24},()=>({action:"inspect",arguments:{paths:[schema.path]},response:{reads:[],alreadyInspectedPaths:[schema.path]}}));
  full.observations.push({action:"inspect",arguments:{paths:pages.map(p=>p.path)},response:{reads:pages,alreadyInspectedPaths:pages.map(p=>p.path),remainingPaths:[],complete:true}});
  const original={...request,user:JSON.stringify(full)};
  const packed=compactZoeAgentContext(original,12000)!;
  const visible=JSON.parse(packed.user), latest=visible.observations.at(-1).response;
  expect(Buffer.byteLength(packed.user)).toBeLessThanOrEqual(12000);
  expect(latest.reads).toEqual(expect.arrayContaining([schema,migration,service]));
  expect(latest.complete).toBe(false);expect(latest.remainingPaths).toContain(route.path);
  const partial=latest.reads.find((p:{path:string})=>p.path===route.path);
  expect(partial.content).toBe(route.content.slice(0,partial.content.length));
  expect(partial.nextOffset).toBe(route.offset+partial.content.length);
  expect(visible.observations).toHaveLength(1);
  expect(original.user).toBe(JSON.stringify(full));
});


it("recovers complete current route and draft source from a checkpoint with an obsolete small learned budget",async()=>{
  const request=fixture(),full=JSON.parse(request.user);
  const route={path:"src/routes/index.tsx",offset:0,content:"r".repeat(23654),totalCharacters:23654,nextOffset:null};
  const schema={path:"prisma/schema.prisma",content:"schema\n".repeat(220),nextOffset:null};
  const migration={path:"prisma/migrations/new/migration.sql",content:"migration\n".repeat(220),nextOffset:null};
  full.currentStagedSources=[schema,migration];full.prefetchedSources=[];
  full.stagedFiles=[schema,migration].map(x=>({path:x.path,characters:x.content.length,create:true}));
  full.observations=Array.from({length:48},()=>({action:"read",arguments:{path:route.path},response:route}));
  const original={...request,user:JSON.stringify(full)},budget={maxUserBytes:12000};let paid=0;
  await generateZoeAgentStepWithContextRecovery(original,48,async(candidate,step)=>{
    expect(step).toBe(48);expect(Buffer.byteLength(candidate.user)).toBeLessThanOrEqual(50000);paid++;
    const view=JSON.parse(candidate.user);expect(view.currentStagedSources).toEqual([schema,migration]);
    expect(view.observations).toContainEqual(full.observations.at(-1));return true;
  },128*1024,budget);
  expect(paid).toBe(1);expect(budget.maxUserBytes).toBeGreaterThan(23654);
  expect(original.user).toBe(JSON.stringify(full));
});

it("retains current early syntax locations and exact repair text together under compaction",()=>{
  const path="src/server/service.ts",content="/*"+"x".repeat(25000)+"*/\nconst broken = ;";
  const diagnostics=[{path,line:2,column:16,code:"TS1109",message:"Expression expected."}];
  const pages=standaloneCompilerRepairSourcePages(diagnostics,new Map([[path,{content}]]));
  const request=fixture(),context=JSON.parse(request.user);
  context.currentSyntaxDiagnostics=diagnostics;context.compilerRepairSourcePages=pages;
  context.currentStagedSources=[{path,content,create:true,nextOffset:null}];
  const full={...request,user:JSON.stringify(context)};
  const packed=compactZoeAgentContext(full,12000)!;const actual=JSON.parse(packed.user);
  expect(actual.currentSyntaxDiagnostics).toEqual(diagnostics);expect(actual.compilerRepairSourcePages).toEqual(pages);
  expect(actual.compilerRepairSourcePages[0].content).toContain("const broken = ;");
  // If a smaller envelope fits diagnostic metadata but not the first page,
  // refuse the reduced request rather than dispatch without its repair site.
  let successes=0,refusals=0;
  for(let budget=1000;budget<6000;budget+=100){
    const reduced=compactZoeAgentContext(full,budget);
    if(reduced){expect(JSON.parse(reduced.user).compilerRepairSourcePages[0]).toEqual(pages[0]);successes++;}else refusals++;
  }
  expect(successes).toBeGreaterThan(0);expect(refusals).toBeGreaterThan(0);
});
