/** Frozen owner-selected subset of one saved source revision. This is a
 * constraint, never an entitlement or a model/tool authorization. */
export type ZoeSavedRepairScope=Readonly<{savedVersion:number;paths:readonly string[]}>;
export function readZoeSavedRepairScope(value:unknown,sourceVersion:number):ZoeSavedRepairScope|null{
 if(!Number.isSafeInteger(sourceVersion)||sourceVersion<1||!value||typeof value!=="object"||Array.isArray(value))return null;
 const v=value as Record<string,unknown>;
 if(Object.keys(v).sort().join(",")!=="paths,savedVersion"||typeof v.savedVersion!=="number"||!Number.isSafeInteger(v.savedVersion)||v.savedVersion<1||v.savedVersion>sourceVersion||!Array.isArray(v.paths)||!v.paths.length||v.paths.length>64)return null;
 const paths=v.paths;
 if(paths.some(p=>typeof p!=="string"||p.length>240||!p.startsWith("src/")||! /\.(?:tsx?|jsx?|css|json|mjs|cjs)$/.test(p)||/[\\\x00-\x1f\x7f]/.test(p)||p.split("/").some((part:string)=>!part||part.startsWith(".")))||new Set(paths).size!==paths.length)return null;
 return {savedVersion:v.savedVersion,paths:[...paths].sort()};
}
export function savedRepairAllowsEdits(scope:ZoeSavedRepairScope,edits:readonly {path:string;create?:boolean}[]):boolean{
 return new Set(edits.map(e=>e.path)).size===edits.length&&edits.every(e=>e.create!==true&&scope.paths.includes(e.path));
}
/** No parallel capability lane may be acquired through a repair checkpoint. */
export function assertSavedRepairCheckpoint(draft:{savedRepair?:ZoeSavedRepairScope;placementReceipt?:unknown;requestedPage:string|null;state:{stagedEdits:readonly {path:string;create?:boolean}[];sourceScope?:unknown;mediaReuse?:unknown;mediaGeneration?:unknown;mediaOptimization?:unknown;pendingImage?:unknown;shopifyDiscoveryBinding?:unknown;shopifyApproval?:unknown;shopifyMediaApproval?:unknown}},sourceVersion:number){
 if(draft.savedRepair===undefined)return;
 const scope=readZoeSavedRepairScope(draft.savedRepair,sourceVersion),s=draft.state;
 if(!scope||JSON.stringify(scope)!==JSON.stringify(draft.savedRepair)||draft.placementReceipt!==undefined||draft.requestedPage!==null||s.sourceScope!==undefined||s.mediaReuse!==undefined||s.mediaGeneration!==undefined||s.mediaOptimization!==undefined||s.pendingImage!==undefined||s.shopifyDiscoveryBinding!==undefined||s.shopifyApproval!==undefined||s.shopifyMediaApproval!==undefined||!savedRepairAllowsEdits(scope,s.stagedEdits))throw Error("SAVED_REPAIR_SCOPE_CHANGED");
}

/** Small server-owned metadata retained when the verified draft is compacted. */
export type ZoeRepairProvenance=Readonly<{previousSavedVersion:number;paths:readonly string[];repairClosed:boolean}>;
export function readZoeRepairProvenance(value:unknown,sourceVersion:number):ZoeRepairProvenance|null{
 if(!value||typeof value!=="object"||Array.isArray(value))return null;
 const v=value as Record<string,unknown>;
 if(Object.keys(v).sort().join(",")!=="paths,previousSavedVersion,repairClosed"||typeof v.previousSavedVersion!=="number"||!Number.isSafeInteger(v.previousSavedVersion)||v.previousSavedVersion<1||v.previousSavedVersion>=sourceVersion||typeof v.repairClosed!=="boolean")return null;
 const scope=readZoeSavedRepairScope({savedVersion:sourceVersion,paths:v.paths},sourceVersion);
 return scope?{previousSavedVersion:v.previousSavedVersion,paths:scope.paths,repairClosed:v.repairClosed}:null;
}
export function readZoeAppliedRepairRevision(value:unknown,projectId:string,sourceVersion:number,activeSavedVersion:number){
 if(!value||typeof value!=="object"||Array.isArray(value))return null;
 const v=value as Record<string,unknown>;
 if(v.projectId!==projectId||v.sourceVersion!==sourceVersion||v.activeSavedVersion!==activeSavedVersion||activeSavedVersion!==sourceVersion)return null;
 const p=readZoeRepairProvenance({previousSavedVersion:v.previousSavedVersion,paths:v.editedPaths,repairClosed:v.repairClosed},sourceVersion);
 return p?{projectId,sourceVersion,activeSavedVersion,previousSavedVersion:p.previousSavedVersion,editedPaths:p.paths,repairClosed:p.repairClosed}:null;
}
export function matchesSavedRepairProvenance(scope:ZoeSavedRepairScope,applied:ReturnType<typeof readZoeAppliedRepairRevision>):boolean{
 return !!applied&&!applied.repairClosed&&scope.savedVersion===applied.activeSavedVersion&&JSON.stringify(scope.paths)===JSON.stringify(applied.editedPaths);
}
