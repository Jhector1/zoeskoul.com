import {describe, expect, it} from "vitest";
import {parseZoeSemanticIntent, zoeSemanticIntentSchema} from "./zoeSemanticIntent";

const edit = {action:"edit", pagePath:"privacy.html", provider:"", reply:"", conversationMode:"act"};

describe("Zoé semantic intent validation", () => {
  it("accepts model-selected routes independently of the user's choice of words", () => {
    expect(parseZoeSemanticIntent(edit)).toEqual({action:"edit",pagePath:"privacy.html",provider:"",reply:""});
    expect(parseZoeSemanticIntent({...edit, pagePath:"none"}).pagePath).toBe("none");
    expect(parseZoeSemanticIntent({action:"answer",pagePath:"none",provider:"",reply:"",conversationMode:"discuss"}).action).toBe("answer");
    expect(parseZoeSemanticIntent({action:"provider_settings",pagePath:"none",provider:"Stripe",reply:"",conversationMode:"act"}).provider).toBe("Stripe");
  });
  it("accepts the literal TanStack homepage only for a genuine edit", () => {
    expect(parseZoeSemanticIntent({...edit,pagePath:"/",runtimeSupport:"supported"})).toEqual({action:"edit",pagePath:"/",provider:"",reply:""});
    expect(parseZoeSemanticIntent({...edit,pagePath:"/",conversationMode:"discuss"}).action).toBe("answer");
    expect(parseZoeSemanticIntent({...edit,pagePath:"/",runtimeSupport:"unsupported"}).action).toBe("answer");
    for (const action of ["answer","full_rebuild","clarify","provider_settings"]) {
      expect(() => parseZoeSemanticIntent({...edit,action,pagePath:"/"})).toThrow("BUILD_INTENT_INVALID");
    }
    for (const pagePath of ["//", "/api", "/src", "/../.env", "/?q=1", "/#main", "src/routes/index.tsx"]) {
      expect(() => parseZoeSemanticIntent({...edit,pagePath})).toThrow("BUILD_INTENT_INVALID");
    }
  });
  it("rejects invalid actions, page paths, and forged intent fields", () => {
    expect(() => parseZoeSemanticIntent({...edit, pagePath:"../../.env"})).toThrow("BUILD_INTENT_INVALID");
    expect(() => parseZoeSemanticIntent({...edit, action:"full_rebuild"})).toThrow("BUILD_INTENT_INVALID");
    expect(() => parseZoeSemanticIntent({...edit, provider:"Stripe"})).toThrow("BUILD_INTENT_INVALID");
    expect(() => parseZoeSemanticIntent({...edit, reply:1})).toThrow("BUILD_INTENT_INVALID");
    expect(parseZoeSemanticIntent({action:"answer",pagePath:"none",provider:"",reply:"An answer generated in the router",conversationMode:"discuss"}).reply).toBe("");
    expect(() => parseZoeSemanticIntent(null)).toThrow("BUILD_INTENT_INVALID");
    expect(() => parseZoeSemanticIntent({...edit,conversationMode:"invented"})).toThrow("BUILD_INTENT_INVALID");
    expect(() => parseZoeSemanticIntent({...edit,conversationMode:undefined})).toThrow("BUILD_INTENT_INVALID");
  });
  it("prevents the model from silently translating an unsupported runtime into an edit", () => {
    expect(parseZoeSemanticIntent({...edit, pagePath:"none", runtimeSupport:"unsupported"}))
      .toEqual({action:"answer",pagePath:"none",provider:"",reply:""});
    expect(parseZoeSemanticIntent({...edit, pagePath:"none", runtimeSupport:"supported"}).action).toBe("edit");
    expect(() => parseZoeSemanticIntent({...edit,runtimeSupport:"pretend-supported"})).toThrow("BUILD_INTENT_INVALID");
  });
  it("routes exploratory requests to conversation even if the model suggests editing", () => {
    expect(parseZoeSemanticIntent({...edit,pagePath:"none",conversationMode:"discuss"}))
      .toEqual({action:"answer",pagePath:"none",provider:"",reply:""});
    expect(parseZoeSemanticIntent({...edit,action:"full_rebuild",pagePath:"none",conversationMode:"discuss"}).action)
      .toBe("answer");
    expect(parseZoeSemanticIntent({action:"provider_settings",pagePath:"none",provider:"payments:stripe",reply:"",conversationMode:"discuss"}).action)
      .toBe("answer");
    // Genuine explicit requests still reach existing authorization/review gates.
    expect(parseZoeSemanticIntent({...edit,pagePath:"none",conversationMode:"act"}).action).toBe("edit");
    expect(parseZoeSemanticIntent({action:"provider_settings",pagePath:"none",provider:"payments:stripe",reply:"",conversationMode:"act"}).action)
      .toBe("provider_settings");
  });
  it("retains the search hint only for an original answer action", () => {
    const answer={action:"answer",pagePath:"none",provider:"",reply:"",conversationMode:"discuss"};
    expect(parseZoeSemanticIntent({...answer,publicResearch:true}).publicResearch).toBe(true);
    expect(parseZoeSemanticIntent({...answer,publicResearch:false}).publicResearch).toBeUndefined();
    expect(parseZoeSemanticIntent({...answer,publicResearch:"true"}).publicResearch).toBeUndefined();
    expect(parseZoeSemanticIntent({...edit,publicResearch:true}).publicResearch).toBeUndefined();
    expect(parseZoeSemanticIntent({...edit,conversationMode:"discuss",publicResearch:true}).publicResearch).toBeUndefined();
  });
  it("publishes a closed structured-output schema", () => {
    const schema = zoeSemanticIntentSchema();
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(["action","pagePath","provider","reply","runtimeSupport","conversationMode","clarificationChoices","connectorRequirements","publicResearch"]);
    expect(schema.properties.conversationMode.enum).toEqual(["discuss","act"]);
    expect(schema.properties.action.enum).toContain("clarify");
  });
});


describe("GEN5C admitted combined website and new image intent",()=>{
  const combined={action:"edit",pagePath:"none",provider:"",reply:"",conversationMode:"act",runtimeSupport:"not-applicable",agentImageGenerationRequired:true};
  const parse=(value:unknown,available=true)=>parseZoeSemanticIntent(value,true,[],true,false,[],false,true,true,available);
  it("marks a combined request as an ordinary agent edit with required new image capability",()=>{
    expect(zoeSemanticIntentSchema(true,true,false,false,true,true,true).required).toContain("agentImageGenerationRequired");
    expect(parse(combined)).toEqual({action:"edit",pagePath:"none",provider:"",reply:"",agentImageGenerationRequired:true});
    expect(parse({...combined,agentImageGenerationRequired:false})).toEqual({action:"edit",pagePath:"none",provider:"",reply:""});
  });
  it("never treats a missing, invalid, disabled or exploratory requirement as execution permission",()=>{
    expect(()=>parse({...combined,agentImageGenerationRequired:undefined})).toThrow();
    expect(()=>parse({...combined,agentImageGenerationRequired:"true"})).toThrow();
    expect(parse(combined,false).action).toBe("clarify");
    expect(parse({...combined,conversationMode:"discuss"}).action).toBe("answer");
    expect(parse({...combined,runtimeSupport:"unsupported"}).action).toBe("answer");
    expect(()=>parse({...combined,action:"generate_image"})).toThrow();
  });
});

describe("provider-neutral authorization planning",()=>{
 const requirement={connectorId:"shopify",capabilities:["content_read"],resourceHint:null};
 const value={action:"edit",pagePath:"none",provider:"",reply:"",runtimeSupport:"supported",conversationMode:"act",connectorRequirements:[requirement]};
 it("retains a connector requirement and required image generation in the original edit",()=>{const intent=parseZoeSemanticIntent({...value,agentImageGenerationRequired:true},true,[],false,false,[],false,true,true,true);expect(intent).toMatchObject({action:"edit",connectorRequirements:[requirement],agentImageGenerationRequired:true});});
 it("allows multiple structurally valid requirements, rejects duplicate or malformed plans and separates settings navigation",()=>{const other={connectorId:"future_provider",capabilities:["read"],resourceHint:null};expect(parseZoeSemanticIntent({...value,connectorRequirements:[requirement,other]}).connectorRequirements).toHaveLength(2);expect(()=>parseZoeSemanticIntent({...value,connectorRequirements:[requirement,requirement]})).toThrow();expect(()=>parseZoeSemanticIntent({...value,connectorRequirements:[{...other,connectorId:"https://example.test"}]})).toThrow();expect(()=>parseZoeSemanticIntent({...value,action:"provider_settings",provider:"commerce:shopify"})).toThrow();});
});


describe("paid worker exact native media placement",()=>{
 const id="asset_"+"a".repeat(32),other="asset_"+"b".repeat(32);
 const common={pagePath:"none",provider:"",reply:"",conversationMode:"act",runtimeSupport:"supported",agentImageGenerationRequired:false};
 const image={...common,action:"place_image",imagePlacement:"website",imageReferenceAssetId:id,imagePlacementUsage:"image-card"};
 const video={...common,action:"place_video",videoPlacement:"website",videoPlacementAssetId:id,videoPlacementUsage:"video-inline"};
 const parse=(v:unknown,images=true,videos=true)=>parseZoeSemanticIntent(v,true,[id],true,videos,[id],images,true,true,true);
 it("exposes exact existing-media actions only when the native placement capability is enabled",()=>{
  const schema=zoeSemanticIntentSchema(true,true,true,true,true,true,true);
  expect(schema.properties.action.enum).toContain("place_image");
  expect(schema.properties.action.enum).toContain("place_video");
  const denied=zoeSemanticIntentSchema(true,true,false,false,true,true,true);
  expect(denied.properties.action.enum).not.toContain("place_image");
  expect(denied.properties.action.enum).not.toContain("place_video");
  expect(()=>parse(image,false)).toThrow("BUILD_INTENT_INVALID");
  expect(()=>parse(video,true,false)).toThrow("BUILD_INTENT_INVALID");
 });
 it("preserves exact selected asset and usage without dispatching a new media operation",()=>{
  expect(parse(image)).toEqual({action:"place_image",pagePath:"none",provider:"",reply:"",placementAssetId:id,placementUsage:"image-card"});
  expect(parse({...image,imagePlacementUsage:"image-hero"}).placementUsage).toBe("image-hero");
  expect(parse(video)).toEqual({action:"place_video",pagePath:"none",provider:"",reply:"",placementAssetId:id,placementUsage:"video-inline"});
  expect(parse({...video,videoPlacementUsage:"video-background"}).placementUsage).toBe("video-background");
 });
 it("does not invent an asset, usage, or permission",()=>{
  for(const v of [{...image,imageReferenceAssetId:other},{...image,imagePlacementUsage:"video-inline"},{...video,videoPlacementAssetId:other},{...video,videoPlacementUsage:"image-card"}])expect(parse(v).action).toBe("clarify");
  for(const v of [image,video]){
   expect(parse({...v,conversationMode:"discuss"}).action).toBe("answer");
   expect(parse({...v,runtimeSupport:"unsupported"}).action).toBe("answer");
   expect(()=>parse({...v,agentImageGenerationRequired:true})).toThrow("BUILD_INTENT_INVALID");
  }
 });
 it("keeps unsupported combined generation and placement closed",()=>{
  expect(parse({...image,action:"generate_image",imageReferenceAssetId:""}).action).toBe("clarify");
  expect(parse({...image,action:"edit_image"}).action).toBe("clarify");
  expect(parse({...video,action:"generate_video"}).action).toBe("clarify");
 });
});

it("accepts exact existing image placement when all new media creation is disabled",()=>{
 const id="asset_"+"a".repeat(32);
 const value={action:"place_image",pagePath:"none",provider:"",reply:"",conversationMode:"act",runtimeSupport:"supported",imagePlacement:"website",imageReferenceAssetId:id,imagePlacementUsage:"image-card"};
 const schema=zoeSemanticIntentSchema(true,false,false,true,false,true,false,false);
 expect(schema.properties.action.enum).toContain("place_image");
 expect(schema.properties.action.enum).not.toContain("generate_image");
 expect(schema.properties.action.enum).not.toContain("edit_image");
 const parse=(v:unknown)=>parseZoeSemanticIntent(v,true,[id],false,false,[],true,false,true);
 expect(parse(value)).toMatchObject({action:"place_image",placementAssetId:id,placementUsage:"image-card"});
 expect(()=>parse({...value,action:"generate_image"})).toThrow();
 expect(parse({...value,imageReferenceAssetId:"asset_"+"b".repeat(32)}).action).toBe("clarify");
});

it("offers a read-only project inventory only when the backend handler is available",()=>{
 const args=[false,[],false,false,[],false,false,false,false,false] as const;
 const input={action:"file_inventory",pagePath:"none",provider:"",reply:"",conversationMode:"act"};
 expect(()=>parseZoeSemanticIntent(input,...args,false)).toThrow("BUILD_INTENT_INVALID");
 expect(parseZoeSemanticIntent(input,...args,true).action).toBe("file_inventory");
 expect(zoeSemanticIntentSchema(false,false,false,false,false,false,false,false,true).properties.action.enum).toContain("file_inventory");
 expect(zoeSemanticIntentSchema().properties.action.enum).not.toContain("file_inventory");
 expect(()=>parseZoeSemanticIntent({...input,action:"trashAsset"},...args,true)).toThrow("BUILD_INTENT_INVALID");
});

// Real TanStack intent uses the same literal route boundary as reviewed edits.
describe("registered TanStack semantic page selection",()=>{
 const parse=(pagePath:unknown,action="edit")=>parseZoeSemanticIntent({...edit,pagePath,action},false,[],false,false,[],false,false,false,false,false,false,false,true);
 it("accepts nested policy routes while retaining legacy behavior",()=>{
  for(const route of ["/","/policies/terms-of-service","/policies/customer-information/returns-and-refunds","none"])expect(parse(route).pagePath).toBe(route);
  expect(()=>parseZoeSemanticIntent({...edit,pagePath:"/policies/terms-of-service"})).toThrow("BUILD_INTENT_INVALID");
  expect(zoeSemanticIntentSchema(false,false,false,false,false,false,false,false,false,false,true).properties.pagePath.maxLength).toBeGreaterThan(49);
 });
 it("distinguishes explicit new-page intent from ordinary page references",()=>{
  const input={...edit,pagePath:"/policies/terms-of-service",createPage:true};
  const parseIntent=(value:unknown)=>parseZoeSemanticIntent(value,false,[],false,false,[],false,false,false,false,false,false,false,true);
  expect(parseIntent(input).createPage).toBe(true);
  expect(parseIntent({...input,createPage:false}).createPage).toBeUndefined();
  expect(parseIntent({...input,pagePath:"none"})).toEqual({action:"edit",pagePath:"none",provider:"",reply:""});
  expect(parseIntent({...input,pagePath:"none",conversationMode:"discuss"}).action).toBe("answer");
  expect(parseIntent({...input,pagePath:"none",runtimeSupport:"unsupported"}).action).toBe("answer");
  expect(()=>parseIntent({...input,action:"answer",pagePath:"none"})).toThrow("BUILD_INTENT_INVALID");
  expect(()=>parseIntent({...input,createPage:"true"})).toThrow("BUILD_INTENT_INVALID");
  expect(zoeSemanticIntentSchema(false,false,false,false,false,false,false,false,false,false,true).required).toContain("createPage");
 });
 it("rejects unsafe targets and scopes on non-edit actions",()=>{
  for(const route of ["//evil","/api/orders","/policies/../auth","/policies/$id","/policies/terms?x=1","/policies/terms#x","/policies//terms","src/routes/index.tsx","terms.html","/policies/%2e%2e","/policies/terms/", "/"+Array(12).fill("long-valid-segment-name").join("/")])expect(()=>parse(route)).toThrow("BUILD_INTENT_INVALID");
  expect(()=>parse("/policies/terms-of-service","answer")).toThrow("BUILD_INTENT_INVALID");
 });
});
