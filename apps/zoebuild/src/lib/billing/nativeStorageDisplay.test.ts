import {describe,it,expect} from "vitest";
import {parseNativeStorageInventory,parseNativeStorageCapacity,formatNativeStorageBytes,nativeStoragePercent,nativeStorageWarning} from "./nativeStorageDisplay";
const payload={resource:"build_managed_binary_bytes",unit:"bytes",capacity:{included:"100",purchased:"20",used:"80",reserved:"10",limit:"120",committed:"90",remaining:"30",excess:"0",state:"approaching"}};
describe("native storage display",()=>{
 it("accounts for reserved capacity",()=>{expect(nativeStoragePercent(parseNativeStorageCapacity(payload))).toBe(75);});
 it("shows specific warning states",()=>{const c=parseNativeStorageCapacity(payload);expect(nativeStorageWarning(c)).toContain("approaching");expect(nativeStorageWarning({...c,state:"almost_full"})).toContain("almost full");expect(nativeStorageWarning({...c,state:"reached"})).toContain("growth is blocked");expect(nativeStorageWarning({...c,state:"normal"})).toBeNull();});
 it("rejects incomplete or inconsistent usage",()=>{expect(()=>parseNativeStorageCapacity({})).toThrow();expect(()=>parseNativeStorageCapacity({...payload,capacity:{...payload.capacity,remaining:"31"}})).toThrow();});
 it("uses exact integers for large values",()=>{expect(formatNativeStorageBytes("9007199254740993")).toBe("8,388,608.00 GiB");expect(formatNativeStorageBytes("1023")).toBe("1,023 B");});
});

const observed={...payload,observedAt:"2026-12-02T12:00:00Z",inventory:{accounting:"observation_only",coverage:"source_revision_checkpoint_manifest_artifact_application_data_catalog",retainedDatabaseBytes:"50",recordedRemoteObjectBytes:"150",observedTotalBytes:"200",categories:{source:"10",revisions:"20",drafts:"5",manifests:"5",artifacts:"10",applicationData:"0",images:"50",videos:"90",other:"10"}}};
describe("additive storage breakdown",()=>{
 it("includes application data exactly once in the ranked DB categories",()=>{const r=parseNativeStorageInventory({...observed,inventory:{...observed.inventory,categories:{...observed.inventory.categories,applicationData:"100"},retainedDatabaseBytes:"150",observedTotalBytes:"300"}});expect(r.rows[0]).toMatchObject({key:"applicationData",bytes:"100"});expect(r.total).toBe("300");});
 it("ranks consumers and keeps the metered allowance separate",()=>{const r=parseNativeStorageInventory(observed);expect(r.total).toBe("200");expect(r.capacity.used).toBe("80");expect(r.rows[0]).toEqual({key:"videos",label:"Videos",bytes:"90",percent:45});expect(r.rows.reduce((s,x)=>s+BigInt(x.bytes),0n)).toBe(200n);});
 it("rejects double-counted, missing and invalid categories",()=>{
  for(const categories of [{...observed.inventory.categories,images:"51"},{...observed.inventory.categories,extra:"0"},{...observed.inventory.categories,images:undefined},{...observed.inventory.categories,videos:"-1"}])expect(()=>parseNativeStorageInventory({...observed,inventory:{...observed.inventory,categories}})).toThrow();
 });
 it("handles zero and preserves exact large integers",()=>{const categories=Object.fromEntries(Object.keys(observed.inventory.categories).map(k=>[k,"0"]));const zero={...observed,inventory:{...observed.inventory,categories,retainedDatabaseBytes:"0",recordedRemoteObjectBytes:"0",observedTotalBytes:"0"}};expect(parseNativeStorageInventory(zero).rows.every(r=>r.percent===0)).toBe(true);const huge="9007199254740993";expect(parseNativeStorageInventory({...zero,inventory:{...zero.inventory,categories:{...categories,videos:huge},recordedRemoteObjectBytes:huge,observedTotalBytes:huge}}).rows[0]).toMatchObject({bytes:huge,percent:100});});
});

it("keeps the effective paid allowance and measured sources during partial publication recovery",()=>{
 const limit=String(25*1024**3);
 const result=parseNativeStorageCapacity({...payload,capacity:{...payload.capacity,included:limit,purchased:"0",limit,
   remaining:String(Number(limit)-90),unverified:["publications","databases"],recovery:"pending",
   measurements:{media:{bytes:"80",observedAt:observed.observedAt},previews:{bytes:"0",pending:"10",observedAt:observed.observedAt},
     databases:{bytes:"20",observedAt:observed.observedAt},publications:{bytes:null,observedAt:null}}}});
 expect(result.limit).toBe(limit);
 expect(result.measurements?.publications?.bytes).toBeNull();
 expect(result.measurements?.databases?.bytes).toBe("20");
 expect(result.recovery).toBe("pending");
});
