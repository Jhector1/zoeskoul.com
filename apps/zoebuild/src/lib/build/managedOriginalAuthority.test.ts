import {describe,expect,it,vi} from "vitest";
vi.mock("server-only",()=>({}));
const f=vi.hoisted(()=>({lock:vi.fn()}));
vi.mock("./lockProjectMediaReferences",()=>({lockProjectMediaReferences:f.lock}));
import {assertManagedOriginalBindings,type ManagedOriginalIntent,type ManagedLibraryOriginal} from "./managedBinaryPrismaPolicy";
import {readManagedOriginalAuthorityInTransaction} from "./managedOriginalAuthorityInTransaction";
import type {ManagedBinaryBinding} from "./managedBinaryRevision";
const scope={ownerId:"owner_test",buildProjectId:"project_test"};
const originalId="asset_"+"a".repeat(32),nativeId="asset_"+"b".repeat(32);
function binding(assetId:string,nodeId:string):ManagedBinaryBinding {
 const sha256="c".repeat(64);
 return {...scope,assetId,nodeId,path:`public/${nodeId}.png`,sha256,objectKey:`project-media/${scope.ownerId}/${scope.buildProjectId}/${assetId}/${sha256}`,mimeType:"image/png",byteLength:24};
}
const native=binding(nativeId,"node_native"),library=binding(originalId,"node_original");
const intent:ManagedOriginalIntent={...native,plannedBaseVersion:1,state:"committed"};
const original:ManagedLibraryOriginal={...library,id:originalId,byteLength:24n,visibility:"private",state:"ready"};
const base={scope,sourceVersion:3,mode:"commit" as const,bindings:[native,library],intents:[intent],originals:[original],allowLibraryOriginals:true};
describe("canonical original media authority",()=>{
 it("uses one authority per exact original identity and does not create another upload intent",()=>{
  expect(assertManagedOriginalBindings(base)).toEqual({newIds:[],nativeIds:[nativeId],libraryIds:[originalId]});
  expect(assertManagedOriginalBindings({...base,bindings:[...base.bindings,{...library,nodeId:"node_repeat",path:"public/second.png"}]}).libraryIds).toEqual([originalId]);
 });
 it("finalizes only a new native upload admitted on this base",()=>{
  expect(assertManagedOriginalBindings({...base,intents:[{...intent,plannedBaseVersion:2,state:"uploaded"}]}).newIds).toEqual([nativeId]);
  expect(()=>assertManagedOriginalBindings({...base,intents:[{...intent,state:"uploaded"}]})).toThrow("MANAGED_DB_ASSET_INTENT_STALE");
 });
 it("never reads uploaded or future native intents as historical committed originals",()=>{
  expect(()=>assertManagedOriginalBindings({...base,mode:"read",intents:[{...intent,state:"uploaded",plannedBaseVersion:2}]})).toThrow("MANAGED_DB_ASSET_INTENT_UNVERIFIED");
  expect(()=>assertManagedOriginalBindings({...base,mode:"read",intents:[{...intent,plannedBaseVersion:3}]})).toThrow("MANAGED_DB_ASSET_INTENT_UNVERIFIED");
 });
 it("rejects missing or ambiguous authority instead of trusting an equal digest",()=>{
  expect(()=>assertManagedOriginalBindings({...base,originals:[]})).toThrow("MANAGED_DB_ORIGINAL_AUTHORITY_INVALID");
  expect(()=>assertManagedOriginalBindings({...base,originals:[{...original,id:"asset_"+"d".repeat(32)}]})).toThrow("MANAGED_DB_ORIGINAL_AUTHORITY_INVALID");
  expect(()=>assertManagedOriginalBindings({...base,intents:[intent,{...library,plannedBaseVersion:1,state:"committed"}]})).toThrow("MANAGED_DB_ORIGINAL_AUTHORITY_AMBIGUOUS");
 });
 it.each([{ownerId:"other_owner"},{buildProjectId:"other_project"},{state:"pending"},{state:"purging"},{visibility:"public"},{objectKey:"other-key"},{sha256:"d".repeat(64)},{mimeType:"image/jpeg"},{byteLength:25n}])("rejects mismatched original metadata %#",delta=>{
  expect(()=>assertManagedOriginalBindings({...base,originals:[{...original,...delta}]})).toThrow("MANAGED_DB_ORIGINAL_AUTHORITY_INVALID");
 });
 it("requires explicit server-side permission to bind catalog originals",()=>{
  expect(()=>assertManagedOriginalBindings({...base,allowLibraryOriginals:false})).toThrow("MANAGED_DB_ORIGINAL_AUTHORITY_INVALID");
 });
 it("takes the shared purge fence only for catalog-original commits",async()=>{
  f.lock.mockReset().mockResolvedValue("code_test");
  const tx={buildManagedBinaryUploadIntent:{findMany:vi.fn(async()=>[intent])},buildMediaAsset:{findMany:vi.fn(async()=>[original])}};
  const client=tx as unknown as Parameters<typeof readManagedOriginalAuthorityInTransaction>[0];
  const revision={...scope,sourceVersion:3,bindings:base.bindings};
  expect(await readManagedOriginalAuthorityInTransaction(client,revision,"read",true)).toEqual({newIds:[],missingCatalogIds:[nativeId],nativeIds:[nativeId],libraryIds:[originalId]});
  expect(f.lock).not.toHaveBeenCalled();
  await readManagedOriginalAuthorityInTransaction(client,revision,"commit",true);
  expect(f.lock).toHaveBeenCalledWith(client,scope);
  f.lock.mockResolvedValue(null);
  await expect(readManagedOriginalAuthorityInTransaction(client,revision,"commit",true)).rejects.toThrow("MANAGED_DB_ORIGINAL_AUTHORITY_INVALID");
 });
});
