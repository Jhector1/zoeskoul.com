export type Switches=Record<string,boolean>;
export type Availability="available"|"planned";
export type Configuration={schemaVersion:1;global:Switches;plans:Record<string,Switches>;availability?:Record<string,Availability>};
export type Revision={id:string;configuration:Configuration};
export type History=Revision&{publishedBy:string;createdAt:string};
export type FeatureRow={key:string;label:string;availabilityControlled:boolean};
export type Report={active:Revision;history:History[];features:string[];featureRows:FeatureRow[];plans:string[];publicationAllowed:boolean;availabilityPublicationAllowed:boolean;availabilityDraft:Configuration};

const keys=(value:unknown,wanted:readonly string[])=>!!value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).length===wanted.length&&wanted.every(k=>Object.prototype.hasOwnProperty.call(value,k));
function switches(value:unknown,features:readonly string[]):value is Switches{
 return keys(value,features)&&features.every(f=>typeof (value as Switches)[f]==="boolean");
}
function availability(value:unknown,features:readonly string[]):value is Record<string,Availability>{
 return keys(value,features)&&features.every(f=>["available","planned"].includes((value as Record<string,Availability>)[f]));
}
export function validateCapabilityReport(report:Report):Report{
 if(!report||!report.active?.id||!Array.isArray(report.features)||!report.features.length||new Set(report.features).size!==report.features.length||
  !Array.isArray(report.plans)||!report.plans.length||new Set(report.plans).size!==report.plans.length||
  !Array.isArray(report.featureRows)||report.featureRows.length!==report.features.length||
  !Array.isArray(report.history)||typeof report.publicationAllowed!=="boolean"||typeof report.availabilityPublicationAllowed!=="boolean")throw Error("Capability policy response invalid.");
 const rows=report.featureRows;
 if(rows.some((row,i)=>row.key!==report.features[i]||typeof row.label!=="string"||!row.label.trim()||typeof row.availabilityControlled!=="boolean"))throw Error("Capability vocabulary invalid.");
 const controlled=rows.filter(row=>row.availabilityControlled).map(row=>row.key);
 const valid=(c:Configuration)=>c?.schemaVersion===1&&switches(c.global,report.features)&&keys(c.plans,report.plans)&&report.plans.every(p=>switches(c.plans[p],report.features))&&(c.availability===undefined||availability(c.availability,controlled));
 if(!valid(report.active.configuration)||!valid(report.availabilityDraft)||!availability(report.availabilityDraft.availability,controlled)||report.history.some(r=>typeof r.id!=="string"||!valid(r.configuration)))throw Error("Capability configuration invalid.");
 return report;
}
export function capabilityDraftChanged(report:Report,draft:Configuration):boolean{
 const active=report.active.configuration;
 return report.features.some(f=>draft.global[f]!==active.global[f]||report.plans.some(p=>draft.plans[p][f]!==active.plans[p][f]))||
  report.featureRows.some(row=>row.availabilityControlled&&draft.availability?.[row.key]!==active.availability?.[row.key]);
}
export function capabilityAvailabilityChanged(report:Report,draft:Configuration):boolean{
 return report.featureRows.some(row=>row.availabilityControlled&&draft.availability?.[row.key]!==report.active.configuration.availability?.[row.key]);
}
/** An Admin must explicitly load and review the suggested initial map. No
 * local defaults, no auto-publish and no writes on load. */
export function initializeCapabilityAvailability(report:Report,draft:Configuration):Configuration{
 if(draft.availability)return draft;
 if(!report.availabilityPublicationAllowed)throw Error("Availability rollout not authorized.");
 return {...draft,availability:{...report.availabilityDraft.availability!}};
}
export function updateCapabilityAvailability(report:Report,draft:Configuration,feature:string,value:Availability):Configuration{
 if(!report.availabilityPublicationAllowed||!draft.availability||!report.featureRows.some(row=>row.key===feature&&row.availabilityControlled)||!["available","planned"].includes(value))throw Error("Availability change not authorized.");
 return {...draft,availability:{...draft.availability,[feature]:value}};
}
/** Historical revisions predating availability restore their recorded plan
 * switches without erasing the current published availability map. */
export function loadCapabilityRevision(report:Report,revision:Revision):Configuration{
 const old=revision.configuration;
 if(old.availability&&report.availabilityPublicationAllowed)return old;
 const current=report.active.configuration.availability;
 const {availability:_,...rest}=old;
 return current?{...rest,availability:current}:rest;
}
