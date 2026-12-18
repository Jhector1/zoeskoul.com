/** Bounded browser contract. No SQL, credentials, allocation or database name. */
export const DATABASE_PAGE_SIZE=20;
export const DATABASE_BROWSER_MAX_RESPONSE=1_000_000;
export type DatabaseRowFilter={column:string;operator:"equals"|"contains"|"lt"|"lte"|"gt"|"gte";value:string}|{column:string;operator:"is-null"|"not-null"};
export type DatabaseRowQuery={search?:string;filter?:DatabaseRowFilter;sort?:{column:string;direction:"asc"|"desc"}};
export type DatabaseRecordTarget={keyColumn:string;keyValue:string};
export type DatabaseBrowseRequest={action:"tables"}|{action:"rows";table:string;offset:number;query?:DatabaseRowQuery;schemaOnly?:true;prepareInsert?:true;prepareTarget?:DatabaseRecordTarget;referenceColumn?:string;referenceSearch?:string;referenceValue?:string};
const textTerm=(value:unknown):value is string=>typeof value==="string"&&value.length>0&&!value.includes("\u0000")&&new TextEncoder().encode(value).length<=256;
const objectRecord=(v:unknown):Record<string,unknown>|null=>v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:null;
export function parseDatabaseRowQuery(value:unknown):DatabaseRowQuery|null {
 const r=objectRecord(value);if(!r||Object.keys(r).some(k=>k!=="search"&&k!=="filter"&&k!=="sort"))return null;
 const query:DatabaseRowQuery={};
 if("search" in r){if(!textTerm(r.search))return null;query.search=r.search;}
 if("filter" in r){const f=objectRecord(r.filter);if(!f||!validDatabaseIdentifier(f.column))return null;const keys=Object.keys(f).sort().join(",");
  if((f.operator==="equals"||f.operator==="contains")&&keys==="column,operator,value"&&typeof f.value==="string"&&!f.value.includes("\u0000")&&new TextEncoder().encode(f.value).length<=256&&(f.operator==="equals"||f.value.length>0))query.filter={column:f.column,operator:f.operator,value:f.value};
  else if((f.operator==="lt"||f.operator==="lte"||f.operator==="gt"||f.operator==="gte")&&keys==="column,operator,value"&&typeof f.value==="string"&&/^-?\d{1,64}(?:\.\d{1,32})?$(?![\s\S])/.test(f.value))query.filter={column:f.column,operator:f.operator,value:f.value};
  else if((f.operator==="is-null"||f.operator==="not-null")&&keys==="column,operator")query.filter={column:f.column,operator:f.operator};else return null;
 }
 if("sort" in r){const s=objectRecord(r.sort);if(!s||Object.keys(s).sort().join(",")!=="column,direction"||!validDatabaseIdentifier(s.column)||(s.direction!=="asc"&&s.direction!=="desc"))return null;query.sort={column:s.column,direction:s.direction};}
 return Object.keys(query).length?query:null;
}
export type DatabaseRecordUpdate={action:"update";table:string;token:string;column:string;value:string|null;touchUpdatedAt?:true};
export type DatabaseRecordInsert={action:"insert";table:string;token:string;values:{column:string;value:string|null}[]};
export type DatabaseRecordDelete={action:"delete";table:string;token:string};
export type DatabaseRecordMutation=DatabaseRecordUpdate|DatabaseRecordInsert|DatabaseRecordDelete;
export type DatabaseBrowserRequest=DatabaseBrowseRequest|DatabaseRecordMutation;
export type DatabaseRecordUpdateResult={kind:"update";updated:boolean};
export type DatabaseRecordMutationResult=DatabaseRecordUpdateResult|{kind:"insert";changed:boolean}|{kind:"delete";changed:boolean};
export type DatabaseBrowserResult=DatabaseBrowseResult|DatabaseRecordMutationResult;
export const isDatabaseMutation=(request:DatabaseBrowserRequest):request is DatabaseRecordMutation=>request.action!=="tables"&&request.action!=="rows";
export type DatabaseInsertPage={token:string;columns:{name:string;type:string;required:boolean;nullable:boolean;defaulted:boolean;automatic?:"uuid"|"timestamp";reference?:true}[]};
export type DatabaseEditPage={columns:number[];tokens:(string|null)[];complete:boolean[][];deletable?:boolean;automaticUpdatedAt?:string;referenceColumns?:string[]};
export const DATABASE_EDIT_VALUE_BYTES=512;
export type DatabaseReferenceChoices={table:string;keyColumn:string;labelColumn?:string;options:{value:string;label:string}[];selected?:{value:string;label:string};more:boolean};
export type DatabaseBrowseResult={kind:"tables";tables:{name:string;readable:boolean}[];truncated:boolean}|{kind:"rows";table:string;columns:{name:string;type:string;preview:boolean}[];rows:(string|null)[][];offset:number;more:boolean;columnsTruncated:boolean;editing?:DatabaseEditPage;inserting?:DatabaseInsertPage;target?:{token:string};referenceChoices?:DatabaseReferenceChoices};
export function validDatabaseIdentifier(v:unknown):v is string {return typeof v==="string"&&v.length>0&&new TextEncoder().encode(v).length<=63&&!/[\u0000-\u001f\u007f]/.test(v)&&! /^(?:_prisma_|__drizzle)/i.test(v);}
export function parseDatabaseRecordTarget(value:unknown):DatabaseRecordTarget|null {
 const r=objectRecord(value);if(!r||Object.keys(r).sort().join(",")!=="keyColumn,keyValue"||!validDatabaseIdentifier(r.keyColumn)||typeof r.keyValue!=="string"||r.keyValue.includes("\u0000")||new TextEncoder().encode(r.keyValue).length>128)return null;
 return {keyColumn:r.keyColumn,keyValue:r.keyValue};
}
export function parseDatabaseBrowseRequest(v:unknown):DatabaseBrowseRequest|null {
 if(!v||typeof v!=="object"||Array.isArray(v))return null;
 const r=v as Record<string,unknown>;
 if(r.action==="tables"&&Object.keys(r).length===1)return {action:"tables"};
 if(r.action==="rows"&&Object.keys(r).sort().join(",")==="action,offset,schemaOnly,table"&&r.schemaOnly===true&&r.offset===0&&validDatabaseIdentifier(r.table))return {action:"rows",table:r.table,offset:0,schemaOnly:true};
 if(r.action==="rows"&&validDatabaseIdentifier(r.table)&&validDatabaseIdentifier(r.referenceColumn)&&typeof r.offset==="number"&&Number.isSafeInteger(r.offset)&&r.offset>=0&&r.offset<=10000&&r.offset%DATABASE_PAGE_SIZE===0){
  if(Object.keys(r).every(k=>["action","offset","referenceColumn","table","referenceSearch","referenceValue"].includes(k))&&(!("referenceSearch" in r)||textTerm(r.referenceSearch))&&(!("referenceValue" in r)||typeof r.referenceValue==="string"&&r.referenceValue.length>0&&!r.referenceValue.includes("\u0000")&&new TextEncoder().encode(r.referenceValue).length<=DATABASE_EDIT_VALUE_BYTES))return {action:"rows",table:r.table,offset:r.offset,referenceColumn:r.referenceColumn,...(typeof r.referenceSearch==="string"?{referenceSearch:r.referenceSearch}:{}),...(typeof r.referenceValue==="string"?{referenceValue:r.referenceValue}:{})};
 }
 if(r.action==="rows"&&(Object.keys(r).sort().join(",")==="action,offset,table"||Object.keys(r).sort().join(",")==="action,offset,query,table")&&validDatabaseIdentifier(r.table)&&typeof r.offset==="number"&&Number.isSafeInteger(r.offset)&&r.offset>=0&&r.offset<=10000&&r.offset%DATABASE_PAGE_SIZE===0){const query="query" in r?parseDatabaseRowQuery(r.query):undefined;if(query===null)return null;return {action:"rows",table:r.table,offset:r.offset,...(query?{query}:{})};}
 return null;
}
export function parseDatabaseRecordUpdate(v:unknown):DatabaseRecordUpdate|null {
 if(!v||typeof v!=="object"||Array.isArray(v))return null;
 const r=v as Record<string,unknown>;
 const keys=Object.keys(r).sort().join(",");
 if(!(keys==="action,column,table,token,value"||keys==="action,column,table,token,touchUpdatedAt,value"&&r.touchUpdatedAt===true)||r.action!=="update"||!validDatabaseIdentifier(r.table)||!validDatabaseIdentifier(r.column)||typeof r.token!=="string"||r.token.length>1024||! /^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/.test(r.token)||!(r.value===null||typeof r.value==="string"&&!r.value.includes("\u0000")&&new TextEncoder().encode(r.value).length<=DATABASE_EDIT_VALUE_BYTES))return null;
 return {action:"update",table:r.table,token:r.token,column:r.column,value:r.value,...(r.touchUpdatedAt===true?{touchUpdatedAt:true as const}:{})};
}
export function parseDatabaseRecordMutation(v:unknown):DatabaseRecordMutation|null {
 const update=parseDatabaseRecordUpdate(v);if(update)return update;
 if(!v||typeof v!=="object"||Array.isArray(v))return null;
 const r=v as Record<string,unknown>,keys=Object.keys(r).sort().join(",");
 if(!validDatabaseIdentifier(r.table)||typeof r.token!=="string"||r.token.length>1024||! /^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/.test(r.token))return null;
 if(r.action==="delete"&&keys==="action,table,token")return {action:"delete",table:r.table,token:r.token};
 if(r.action!=="insert"||keys!=="action,table,token,values"||!Array.isArray(r.values)||r.values.length>24||new TextEncoder().encode(JSON.stringify(r.values)).length>1900)return null;
 const values:DatabaseRecordInsert["values"]=[],seen=new Set<string>();
 for(const item of r.values){if(!item||typeof item!=="object"||Array.isArray(item)||Object.keys(item).sort().join(",")!=="column,value"||!validDatabaseIdentifier(item.column)||seen.has(item.column)||!(item.value===null||typeof item.value==="string"&&!item.value.includes("\u0000")&&new TextEncoder().encode(item.value).length<=DATABASE_EDIT_VALUE_BYTES))return null;seen.add(item.column);values.push({column:item.column,value:item.value});}
 return {action:"insert",table:r.table,token:r.token,values};
}
function parseDatabaseCommandPreparation(raw:Record<string,unknown>|null):DatabaseBrowseRequest|null {
 if(!raw||raw.action!=="rows"||raw.offset!==0||!validDatabaseIdentifier(raw.table))return null;
 const keys=Object.keys(raw).sort().join(",");
 if(keys==="action,offset,prepareInsert,table"&&raw.prepareInsert===true)return {action:"rows",table:raw.table,offset:0,prepareInsert:true};
 const target=keys==="action,offset,prepareTarget,table"?parseDatabaseRecordTarget(raw.prepareTarget):null;
 return target?{action:"rows",table:raw.table,offset:0,prepareTarget:target}:null;
}
type DevelopmentBrowserScope={ownerId:string;projectId:string;request:DatabaseBrowserRequest;environment?:never;schemaBinding?:string;recordCommandBinding?:string;recordQueryBinding?:string};
type ProductionBrowserScope={ownerId:string;projectId:string;environment:"production";request:DatabaseBrowserRequest;editMode?:true;confirmed?:true;commandPreparation?:true};
/** Manual production edits require an explicit edit-mode read and explicit
 * confirmation on a write. Private command preparation is opt-in only;
 * public callers cannot request it. No arbitrary database selectors. */
export function parseProductionDatabaseBrowserRequest(value:unknown,allowPrivatePreparation=false):{request:ProductionBrowserScope["request"];editMode?:true;confirmed?:true;commandPreparation?:true}|null{
 const r=objectRecord(value);if(!r||r.environment!=="production")return null;
 const keys=Object.keys(r).sort().join(","),read=parseDatabaseBrowseRequest(r.request);
 if(allowPrivatePreparation&&keys==="commandPreparation,editMode,environment,request"&&r.commandPreparation===true&&r.editMode===true){
  const prep=parseDatabaseCommandPreparation(objectRecord(r.request));
  return prep?{request:prep,editMode:true,commandPreparation:true}:null;
 }
 if(keys==="environment,request"&&read&&!(read.action==="rows"&&(read.schemaOnly||read.referenceColumn)))return {request:read};
 if(keys==="editMode,environment,request"&&r.editMode===true&&read?.action==="rows"&&!read.schemaOnly)return {request:read,editMode:true};
 const mutation=parseDatabaseRecordMutation(r.request);
 if(keys==="confirmed,environment,request"&&r.confirmed===true&&mutation)return {request:mutation,confirmed:true};
 return null;
}
export function parseDatabaseBrowserScope(v:unknown):DevelopmentBrowserScope|ProductionBrowserScope|null{
 if(!v||typeof v!=="object"||Array.isArray(v))return null;
 const r=v as Record<string,unknown>,raw=objectRecord(r.request);
 // Production accepts only the private preparation envelope or normal browser operations; never development bindings or allocation selectors.
 if("environment" in r){
  const {ownerId,projectId,...envelope}=r;
  if(typeof ownerId!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(ownerId)||typeof projectId!=="string"||!/^[A-Za-z0-9_-]{4,128}$/.test(projectId))return null;
  const parsed=parseProductionDatabaseBrowserRequest(envelope,true);if(!parsed)return null;
  return {ownerId,projectId,environment:"production",...parsed};
 }
 const schemaBinding=r.schemaBinding,recordCommandBinding=r.recordCommandBinding,recordQueryBinding=r.recordQueryBinding;
 const request=parseDatabaseBrowseRequest(r.request)??parseDatabaseRecordMutation(r.request)??parseDatabaseCommandPreparation(raw);
 if("recordQueryBinding" in r&&(typeof recordQueryBinding!=="string"||! /^[a-f0-9]{64}$/.test(recordQueryBinding)||schemaBinding!==undefined||recordCommandBinding!==undefined||request?.action!=="rows"||request.schemaOnly!==undefined||request.prepareInsert!==undefined||request.prepareTarget!==undefined||request.referenceColumn!==undefined||request.offset!==0))return null;
 if("schemaBinding" in r&&(typeof schemaBinding!=="string"||! /^[a-f0-9]{64}$/.test(schemaBinding)||!(request?.action==="tables"||request?.action==="rows"&&request.schemaOnly===true)))return null;
 if("recordCommandBinding" in r&&(typeof recordCommandBinding!=="string"||! /^[a-f0-9]{64}$/.test(recordCommandBinding)||schemaBinding!==undefined||!(request&& (isDatabaseMutation(request)||request.action==="rows"&&(request.prepareInsert===true||request.prepareTarget!==undefined)))))return null;
 if(request?.action==="rows"&&(request.prepareInsert===true||request.prepareTarget!==undefined)&&recordCommandBinding===undefined)return null;
 if(Object.keys(r).length!==(3+(schemaBinding===undefined?0:1)+(recordCommandBinding===undefined?0:1)+(recordQueryBinding===undefined?0:1))||typeof r.ownerId!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(r.ownerId)||typeof r.projectId!=="string"||!/^[A-Za-z0-9_-]{4,128}$/.test(r.projectId)||!request)return null;
 return {ownerId:r.ownerId,projectId:r.projectId,request,...(typeof schemaBinding==="string"?{schemaBinding}:{}),...(typeof recordCommandBinding==="string"?{recordCommandBinding}:{}),...(typeof recordQueryBinding==="string"?{recordQueryBinding}:{})};
}
