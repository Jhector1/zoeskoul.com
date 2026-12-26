const keys=["included","purchased","used","reserved","limit","committed","remaining","excess"] as const;
const states=["normal","approaching","almost_full","reached","over_limit"] as const;
export const measurementLabels={media:"Managed media",previews:"Preview workspaces",databases:"Application databases",publications:"Published bundles"} as const;
type Measurement={bytes:string|null;observedAt:string|null;pending?:string|null};
export type NativeStorageCapacity=Record<typeof keys[number],string>&{state:typeof states[number];unverified?:string[];measurements?:Partial<Record<keyof typeof measurementLabels,Measurement>>;recovery?:"pending"|"complete"};
export function parseNativeStorageCapacity(payload:unknown):NativeStorageCapacity {
 if(!payload||typeof payload!=="object")throw Error("Storage information could not be verified.");
 const row=payload as Record<string,unknown>;
 if(row.resource!=="build_managed_binary_bytes"||row.unit!=="bytes"||!row.capacity||typeof row.capacity!=="object")throw Error("Storage information could not be verified.");
 const c=row.capacity as Record<string,unknown>;
 if(!keys.every(k=>typeof c[k]==="string"&&/^(0|[1-9][0-9]{0,20})$/.test(c[k] as string))||!states.some(s=>s===c.state))throw Error("Storage information could not be verified.");
 if(c.unverified!==undefined&&(!Array.isArray(c.unverified)||!c.unverified.every(item=>typeof item==="string"&&Object.hasOwn(measurementLabels,item))))throw Error("Storage coverage could not be verified.");
 if(c.measurements!==undefined){
   const quantity=(value:unknown)=>value===null||typeof value==="string"&&/^(0|[1-9][0-9]{0,20})$/.test(value);
   if(!c.measurements||typeof c.measurements!=="object"||Array.isArray(c.measurements)||
      (c.recovery!=="complete"&&c.recovery!=="pending"))throw Error("Invalid measurement coverage.");
   for(const [name,m] of Object.entries(c.measurements)){
     if(!Object.hasOwn(measurementLabels,name)||!m||!quantity(m.bytes)||m.pending!==undefined&&!quantity(m.pending)||
        m.observedAt!==null&&(typeof m.observedAt!=="string"||!Number.isFinite(Date.parse(m.observedAt))))throw Error("Invalid storage observation.");
   }
 }
 const result=c as NativeStorageCapacity;
 const used=BigInt(result.used),reserved=BigInt(result.reserved),limit=BigInt(result.limit),committed=used+reserved;
 if(limit!==BigInt(result.included)+BigInt(result.purchased)||committed!==BigInt(result.committed)||BigInt(result.remaining)!==(limit>committed?limit-committed:0n)||BigInt(result.excess)!==(committed>limit?committed-limit:0n))throw Error("Storage information could not be verified.");
 return result;
}
export function formatNativeStorageBytes(value:string):string {
 const bytes=BigInt(value),gib=1073741824n,mib=1048576n,kib=1024n;
 const [scale,unit]=bytes>=gib?[gib,"GiB"]:bytes>=mib?[mib,"MiB"]:bytes>=kib?[kib,"KiB"]:[1n,"B"];
 if(scale===1n)return `${bytes.toLocaleString("en-US")} B`;
 const hundredths=bytes*100n/scale;
 return `${(hundredths/100n).toLocaleString("en-US")}.${(hundredths%100n).toString().padStart(2,"0")} ${unit}`;
}
export function nativeStoragePercent(c:NativeStorageCapacity):number {
 const limit=BigInt(c.limit),committed=BigInt(c.committed);
 return limit===0n||committed>=limit?100:Number(committed*10000n/limit)/100;
}
export function nativeStorageWarning(c:NativeStorageCapacity|null):string|null {
 return c?.state==="approaching"?"Your native file storage is approaching its allowance.":c?.state==="almost_full"?"Your native file storage is almost full.":c?.state==="reached"||c?.state==="over_limit"?"Native file storage capacity reached. Additional file growth is blocked; existing files are retained.":null;
}


const inventoryLabels = {
 source:"Current source", revisions:"Saved versions", drafts:"AI working drafts",
 manifests:"Source manifests", artifacts:"Build artifacts", applicationData:"Application data", images:"Images", videos:"Videos", other:"Other remote files",
} as const;
type InventoryKey=keyof typeof inventoryLabels;
export function parseNativeStorageInventory(payload:unknown) {
 const capacity=parseNativeStorageCapacity(payload);
 const p=payload as {inventory?:unknown;observedAt?:unknown};
 const invalid=()=>Error("Storage breakdown could not be verified.");
 if(!p.inventory||typeof p.inventory!=="object")throw invalid();
 const i=p.inventory as Record<string,unknown>;
 if(i.accounting!=="observation_only"||i.coverage!=="source_revision_checkpoint_manifest_artifact_application_data_catalog"||!i.categories||typeof i.categories!=="object")throw invalid();
 const bytes=(value:unknown):bigint=>{
  if(typeof value!=="string"||! /^(0|[1-9][0-9]{0,20})$/.test(value))throw invalid();
  return BigInt(value);
 };
 const categories=i.categories as Record<string,unknown>;
 const coverage=i.applicationDatabaseCoverage??"unavailable";
 if(coverage!=="none"&&coverage!=="measured"&&coverage!=="unavailable")throw invalid();
 // Old diagnostic responses never established independent database coverage.
 if(i.applicationDatabaseCoverage!==undefined&&(coverage==="none"||coverage==="unavailable")&&categories.applicationData!=="0")throw invalid();
 const keys=Object.keys(inventoryLabels) as InventoryKey[];
 if(Object.keys(categories).length!==keys.length)throw invalid();
 const total=bytes(i.observedTotalBytes),db=bytes(i.retainedDatabaseBytes),remote=bytes(i.recordedRemoteObjectBytes);
 const rows=keys.map(key=>({key,label:inventoryLabels[key],bytes:bytes(categories[key])}));
 if(rows.slice(0,6).reduce((sum,r)=>sum+r.bytes,0n)!==db||rows.slice(6).reduce((sum,r)=>sum+r.bytes,0n)!==remote||db+remote!==total)throw invalid();
 if(typeof p.observedAt!=="string"||!Number.isFinite(Date.parse(p.observedAt)))throw invalid();
 return {capacity,publishedBytes:i.publishedBytes==null?null:bytes(i.publishedBytes).toString(),total:total.toString(),observedAt:p.observedAt,applicationDatabaseCoverage:coverage,rows:rows.sort((a,b)=>a.bytes===b.bytes?0:a.bytes>b.bytes?-1:1).map(r=>({...r,bytes:r.bytes.toString(),percent:total===0n?0:Number(r.bytes*10000n/total)/100}))};
}
