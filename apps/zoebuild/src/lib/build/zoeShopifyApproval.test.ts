import {describe,it,expect,vi} from "vitest";
import {createHash} from "node:crypto";
import {parseProposedShopifyMedia,bindShopifyApprovalAsset,matchesShopifyApprovalSource,shopifyApprovalFileRequest,readShopifyApprovalAsset} from "./zoeShopifyApproval";
import {parseProposedShopifyContent,pendingShopifyContentApproval,shopifyApprovalScopes,readShopifyApprovalReceipt,SHOPIFY_APPROVAL_ACTION} from "./zoeShopifyApproval";
import {shopifyMutationIdentity} from "@/lib/commerce/shopifyMutationJournal";
import type {ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";
const shop="example.myshopify.com",proposal={method:"entries.create",input:{type:"banner",handle:"home",fields:[{key:"title",value:"Hello"}]}};
const write=parseProposedShopifyContent(JSON.stringify(proposal),shop)!;
const scope={buildProjectId:"project",storeId:"store",actorUserId:"owner",binding:"a".repeat(64)};
const state={phase:"working",shopifyApproval:true,shopifyDiscoveryBinding:scope.binding,observations:[{action:SHOPIFY_APPROVAL_ACTION,arguments:{method:write.method},response:write}]} as unknown as ZoeAgentCheckpointState;
describe("Shopify proposal contract and receipt",()=>{
 it("validates proposal without accepting model store or confirmation",()=>{expect(write).toEqual({...proposal,shop,confirmed:true});expect(shopifyApprovalScopes(write)).toEqual(["write_metaobjects"]);for(const extra of [{shop:"other.myshopify.com"},{confirmed:true},{url:"https://evil.test"}])expect(parseProposedShopifyContent(JSON.stringify({...proposal,...extra}),shop)).toBeNull();expect(parseProposedShopifyContent(JSON.stringify({method:"files.publish",input:{assetId:"x"}}),shop)).toBeNull();expect(parseProposedShopifyContent("x".repeat(16001),shop)).toBeNull();});
 it("requires last pending proposal on frozen working task",()=>{expect(pendingShopifyContentApproval(state)).toEqual(write);expect(pendingShopifyContentApproval({...state,shopifyApproval:undefined})).toBeNull();expect(pendingShopifyContentApproval({...state,phase:"proposal-ready"})).toBeNull();expect(pendingShopifyContentApproval({...state,observations:[]})).toBeNull();});
 it("reads exact digest receipt, no mutation",async()=>{const identity=shopifyMutationIdentity(scope,write);const query=vi.fn(async()=>[{...identity,state:"confirmed",result:{id:"gid://shopify/Metaobject/1",type:"banner",handle:"home"}}]);const client={$queryRaw:query} as never;expect(await readShopifyApprovalReceipt(client,scope,write)).toMatchObject({operationId:identity.id,state:"confirmed"});expect(query).toHaveBeenCalledTimes(1);});
});

const bytes=new Uint8Array([1,2,3,4]),assetId="asset_0123456789abcdef",file=parseProposedShopifyMedia(JSON.stringify({method:"files.publish",input:{assetId}}),shop)!;
const row={id:assetId,sha256:createHash("sha256").update(bytes).digest("hex"),kind:"image",mimeType:"image/png",byteLength:bytes.length,altText:"Banner",visibility:"private",state:"ready",origin:"generated"};
const media=bindShopifyApprovalAsset(file,row)!;
const mediaState={...state,shopifyMediaApproval:true as const,observations:[{action:SHOPIFY_APPROVAL_ACTION,arguments:{method:file.method},response:media}]};
describe("Shopify media approval binds the exact private asset",()=>{
 it("accepts only model asset ID, not a URL, digest, metadata or store override",()=>{
  expect(file).toEqual({method:"files.publish",shop,confirmed:true,input:{assetId}});
  for(const input of [{assetId,url:"https://evil.test/a.png"},{assetId,sha256:row.sha256},{assetId,kind:"image"},{assetId:"x"}])expect(parseProposedShopifyMedia(JSON.stringify({method:"files.publish",input}),shop)).toBeNull();
  expect(parseProposedShopifyMedia(JSON.stringify({method:"files.publish",input:{assetId},shop}),shop)).toBeNull();
 });
 it("binds deterministic filename and only supported ready private owned media",()=>{
  expect(media.asset).toMatchObject({sha256:row.sha256,byteLength:4,mimeType:"image/png",filename:expect.stringMatching(/^zoebuild-[a-f0-9]{64}\.png$/)});
  for(const patch of [{id:"asset_other"},{visibility:"public"},{state:"pending"},{byteLength:0},{byteLength:20*1024*1024+1},{sha256:"x"},{mimeType:"image/avif"},{origin:"other"},{kind:"video",mimeType:"video/mp4",origin:"uploaded"}])expect(bindShopifyApprovalAsset(file,{...row,...patch})).toBeNull();
  expect(bindShopifyApprovalAsset(file,{...row,kind:"video",mimeType:"video/mp4"})?.asset.filename).toMatch(/\.mp4$/);
 });
 it("validates exact persisted media proposal only when admitted at task creation",()=>{
  expect(pendingShopifyContentApproval(mediaState)).toEqual(media);
  expect(pendingShopifyContentApproval({...mediaState,shopifyMediaApproval:undefined})).toBeNull();
  expect(pendingShopifyContentApproval({...mediaState,observations:[{...mediaState.observations[0],response:{...media,asset:{...media.asset,filename:"forged.png"}}}]})).toBeNull();
  expect(pendingShopifyContentApproval({...mediaState,observations:[{...mediaState.observations[0],response:{...media,asset:{...media.asset,objectKey:"secret"}}}]})).toBeNull();
 });
 it("scopes metadata lookup by authenticated owner and project, does not select storage keys",async()=>{
  const findFirst=vi.fn(async(_arg:unknown)=>({...row,byteLength:BigInt(row.byteLength)}));const client={buildMediaAsset:{findFirst}} as never;
  expect(await readShopifyApprovalAsset(client,scope,file)).toEqual(media);
  expect(findFirst.mock.calls[0]?.[0]).toMatchObject({where:{id:assetId,buildProjectId:"project",ownerId:"owner",visibility:"private",state:"ready"}});
  expect(JSON.stringify(findFirst.mock.calls)).not.toContain("objectKey");
 });
 it("checks exact bytes as well as ID, digest, alt, type and length before dispatch",()=>{
  const source={assetId,kind:row.kind,mimeType:row.mimeType,sha256:row.sha256,altText:row.altText,bytes};
  expect(matchesShopifyApprovalSource(media,source)).toBe(true);
  for(const patch of [{assetId:"asset_other"},{sha256:"b".repeat(64)},{bytes:new Uint8Array([1,2,3,5])},{bytes:new Uint8Array([1])},{altText:"Changed"},{mimeType:"image/jpeg"}])expect(matchesShopifyApprovalSource(media,{...source,...patch})).toBe(false);
 });
 it("uses the identical journal identity as direct media publication and preserves processing status",async()=>{
  const identity=shopifyMutationIdentity(scope,shopifyApprovalFileRequest(media),row.sha256);
  const query=vi.fn(async()=>[{...identity,state:"confirmed",result:{id:"gid://shopify/MediaImage/1",filename:media.asset.filename,status:"PROCESSING"}}]);
  expect(await readShopifyApprovalReceipt({$queryRaw:query} as never,scope,media)).toMatchObject({operationId:identity.id,state:"confirmed",result:{status:"PROCESSING"}});
 });
});
