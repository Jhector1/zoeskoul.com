import {validDatabaseIdentifier} from "./projectDatabaseBrowserContract";
import type {ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";

/** Explicit no-source completion, using the existing propose envelope so the
 * metered action schema and existing provider response format do not change. */
export const DATABASE_SCHEMA_COMPLETION_QUERY="database-schema-result";
const COMPLETION_ACTION="database_schema_completed";
type Observation=ZoeAgentCheckpointState["observations"][number];
type SchemaEvidence={tables:{name:string;readable:boolean}[];truncated:boolean}|{table:string;columns:{name:string;type:string;preview:boolean}[];columnsTruncated:boolean};
const record=(v:unknown):Record<string,unknown>|null=>v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:null;
const exact=(v:Record<string,unknown>,keys:string)=>Object.keys(v).sort().join(",")===keys;

// Only the metadata produced by the catalog-only authority is eligible.
// Do not copy arbitrary model prose, row values, credentials or write tokens.
function schemaEvidence(path:string,value:unknown):SchemaEvidence|null {
 const r=record(value);if(!r)return null;
 if(path===""){
  if(!exact(r,"tables,truncated")||!Array.isArray(r.tables)||r.tables.length>200||typeof r.truncated!=="boolean")return null;
  const tables:Extract<SchemaEvidence,{tables:unknown}>["tables"]=[];
  for(const item of r.tables){const t=record(item);if(!t||!exact(t,"name,readable")||!validDatabaseIdentifier(t.name)||typeof t.readable!=="boolean")return null;tables.push({name:t.name,readable:t.readable});}
  return {tables,truncated:r.truncated};
 }
 if(!validDatabaseIdentifier(path)||!exact(r,"columns,columnsTruncated,table")||r.table!==path||!Array.isArray(r.columns)||!r.columns.length||r.columns.length>24||typeof r.columnsTruncated!=="boolean")return null;
 const columns:Extract<SchemaEvidence,{columns:unknown}>["columns"]=[];
 for(const item of r.columns){const c=record(item);if(!c||!exact(c,"name,preview,type")||!validDatabaseIdentifier(c.name)||typeof c.type!=="string"||!c.type.length||new TextEncoder().encode(c.type).length>63||/[\u0000-\u001f\u007f]/.test(c.type)||typeof c.preview!=="boolean")return null;columns.push({name:c.name,type:c.type,preview:c.preview});}
 return {table:path,columns,columnsTruncated:r.columnsTruncated};
}
// Database identifiers can contain Markdown or HTML punctuation. Encode those
// characters for display rather than letting a table name become a link or tag.
const label=(s:string)=>s.replace(/[^\p{L}\p{N} .-]/gu,c=>Array.from(c).map(ch=>`U+${ch.codePointAt(0)!.toString(16).toUpperCase()}`).join(" "));
function resultText(e:SchemaEvidence):string {
 const suffix=" No records or source files changed.";
 const catalog="tables" in e;
 const items=catalog?e.tables.map(t=>`${label(t.name)}${t.readable?"":" (not readable)"}`):e.columns.map(c=>`${label(c.name)} (${label(c.type)})`);
 const limited=catalog?e.truncated:e.columnsTruncated;
 const heading=catalog?`Development database: ${e.tables.length}${limited?"+":""} observed ${e.tables.length===1&&!limited?"table":"tables"}.`:`Development table ${label(e.table)}: ${e.columns.length}${limited?"+":""} observed ${e.columns.length===1&&!limited?"column":"columns"}.`;
 // Bound to the existing terminal chat envelope (500 characters). Omitted
 // names are explicitly marked; no implied complete catalog or row access.
 const shown:string[]=[];
 for(const item of items){if((heading+" "+[...shown,item].join(", ")+". More names omitted."+suffix).length>480)break;shown.push(item);}
 const text=heading+(shown.length?" "+shown.join(", ")+".":"")+(shown.length<items.length||limited?" More names omitted.":"")+suffix;
 // Very unusual identifier spelling can expand while escaping punctuation.
 return text.length<=480?text:`Development database schema inspected. ${items.length}${limited?"+":""} ${catalog?"tables":"columns"} observed; names omitted.${suffix}`;
}
export function createDatabaseSchemaCompletion(observations:readonly Observation[],path:string):{observation:Observation;text:string}|null {
 for(let i=observations.length-1;i>=0;i--){const item=observations[i];if(item?.action!=="database_schema"||item.arguments?.path!==path)continue;
  const evidence=schemaEvidence(path,item.response);if(!evidence)continue;
  const text=resultText(evidence);return {text,observation:{action:COMPLETION_ACTION,arguments:{path},response:{evidence,text}}};
 }
 return null;
}
export const hasDatabaseSchemaCompletion=(observations:readonly Observation[])=>observations.some(o=>o?.action===COMPLETION_ACTION);
/** Read only an exact authenticated checkpoint result. It is not a source
 * proposal, a verification receipt, a mutation receipt or a write grant. */
export function readDatabaseSchemaCompletion(state:Pick<ZoeAgentCheckpointState,"phase"|"databaseSchemaBinding"|"stagedEdits"|"observations"|"proposalSummary"|"verifiedCandidate"|"sourceScope"|"pendingImage">):string|null {
 if(state.phase!=="proposal-ready"||!state.databaseSchemaBinding||!/^[a-f0-9]{64}$/.test(state.databaseSchemaBinding)||state.stagedEdits.length||state.verifiedCandidate||state.sourceScope||state.pendingImage)return null;
 const matches=state.observations.filter(o=>o?.action===COMPLETION_ACTION);if(matches.length!==1)return null;
 const item=matches[0];if(item!==state.observations.at(-1)||!record(item.arguments)||!exact(item.arguments,"path")||typeof item.arguments.path!=="string")return null;
 const r=record(item.response);if(!r||!exact(r,"evidence,text"))return null;
 const evidence=schemaEvidence(item.arguments.path,r.evidence);if(!evidence)return null;
 const text=resultText(evidence);return r.text===text&&state.proposalSummary===text?text:null;
}
