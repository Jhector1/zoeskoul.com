import {DATABASE_PAGE_SIZE,parseDatabaseBrowseRequest,validDatabaseIdentifier,type DatabaseBrowseRequest,type DatabaseBrowserResult,type DatabaseRowQuery} from "./projectDatabaseBrowserContract";

export type ZoeDatabaseRecordQuery=Readonly<{table:string;limit:number;query?:DatabaseRowQuery;environment?:"production"}>;
export const DATABASE_QUERY_REPLY_PREFIX="Development database query result (read-only).";
export const PRODUCTION_DATABASE_QUERY_CARD_PREFIX="[zoe-production-query-v1] ";
export const PRODUCTION_DATABASE_QUERY_CONTEXT_TEXT="A read-only production database query was prepared. Live record values are not stored in chat; use the query card to view current records.";
export const DATABASE_QUERY_CONTEXT_TEXT="Development database query completed. Record values are omitted from AI conversation context; request a new database read if needed.";
export function parseZoeDatabaseRecordQuery(value:unknown):ZoeDatabaseRecordQuery|null{
 if(typeof value!=="string"||new TextEncoder().encode(value).length>2000)return null;
 let parsed:unknown;try{parsed=JSON.parse(value);}catch{return null;}
 if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))return null;
 const r=parsed as Record<string,unknown>,keys=Object.keys(r).sort().join(",");
 if(!["limit,table","limit,query,table","environment,limit,table","environment,limit,query,table"].includes(keys)||("environment" in r&&r.environment!=="production")||typeof r.limit!=="number"||!Number.isSafeInteger(r.limit)||r.limit<1||r.limit>DATABASE_PAGE_SIZE)return null;
 const request=parseDatabaseBrowseRequest({action:"rows",table:r.table,offset:0,...("query" in r?{query:r.query}:{})});
 if(request?.action!=="rows")return null;
 return {table:request.table,limit:r.limit,...(request.query?{query:request.query}:{}),...(r.environment==="production"?{environment:"production" as const}:{})};
}
// Render data as inert quoted text, never as model-generated prose, markdown
// links, chat interaction commands or executable content. Bound the receipt.
const literal=(value:unknown)=>JSON.stringify(value).replace(/[<>`\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g,c=>"\\u"+c.charCodeAt(0).toString(16).padStart(4,"0"));
const invalid=()=>({ok:false as const,code:"DATABASE_QUERY_UNAVAILABLE",message:"The development database query could not be confirmed. Check the exact table, columns, supported types and database availability in Manage → Databases. No source or database change was dispatched."});
export function formatZoeDatabaseRecordQuery(command:ZoeDatabaseRecordQuery,result:DatabaseBrowserResult):string|null{
 if(result.kind!=="rows"||result.table!==command.table||result.offset!==0||typeof result.more!=="boolean"||typeof result.columnsTruncated!=="boolean"||result.editing!==undefined||result.inserting!==undefined||result.target!==undefined||!Array.isArray(result.columns)||result.columns.length<1||result.columns.length>24||!Array.isArray(result.rows)||result.rows.length>DATABASE_PAGE_SIZE)return null;
 const columns=result.columns;
 if(!columns.every(c=>c&&validDatabaseIdentifier(c.name)&&typeof c.type==="string"&&c.type.length>0&&c.type.length<=63&&typeof c.preview==="boolean")||new Set(columns.map(c=>c.name)).size!==columns.length)return null;
 if(!result.rows.every(row=>Array.isArray(row)&&row.length===columns.length&&row.every((v,i)=>v===null||columns[i]!.preview&&typeof v==="string"&&v.length<=1024)))return null;
 // Short values for chat; make every omitted row and preview limitation explicit.
 const selected=result.rows.slice(0,command.limit);
 let count=0,body="";
 const names=literal(columns.map(c=>c.name));
 for(const row of selected){const line=literal(row.map((v,i)=>!columns[i]!.preview?"[not previewable]":v!==null&&v.length>160?v.slice(0,160)+"…":v));if(new TextEncoder().encode(body+line).length>24_000)break;body+=line+"\n";count++;}
 const more=result.more||count<result.rows.length;
 return `${command.environment==="production"?"Production database query result (read-only).":DATABASE_QUERY_REPLY_PREFIX}\n\nShowing ${count} record(s). ${more?"Additional matching records were not displayed.":"No additional matching records in this result."}\n${result.columnsTruncated?"Some columns were omitted. ":""}Values are bounded previews; long values may be shortened and unsupported columns are marked. This is not a total count.\n\n\`\`\`text\nTable: ${literal(command.table)}\nColumns: ${names}\n${body}\`\`\``;
}
export async function runZoeDatabaseRecordQuery(command:ZoeDatabaseRecordQuery,port:Readonly<{
 authorize:()=>Promise<boolean>;observe:()=>Promise<string|null>;admitRead:()=>Promise<boolean>;read:(request:DatabaseBrowseRequest,binding:string)=>Promise<DatabaseBrowserResult>;
}>):Promise<{ok:true;text:string}|{ok:false;code:string;message:string}>{
 const checked=parseZoeDatabaseRecordQuery(JSON.stringify(command));if(!checked||checked.environment==="production")return invalid();
 if(!await port.authorize())return invalid();
 const binding=await port.observe();if(!binding||! /^[a-f0-9]{64}$/.test(binding))return invalid();
 if(!await port.admitRead())return {ok:false,code:"DATABASE_QUERY_RATE_LIMITED",message:"The database read is rate limited or temporarily unavailable. No query was dispatched."};
 if(!await port.authorize()||await port.observe()!==binding)return invalid();
 let response:DatabaseBrowserResult;
 try{response=await port.read({action:"rows",table:checked.table,offset:0,...(checked.query?{query:checked.query}:{})},binding);}catch{return invalid();}
 if(!await port.authorize()||await port.observe()!==binding)return invalid();
 const text=formatZoeDatabaseRecordQuery(checked,response);return text?{ok:true,text}:invalid();
}

/** Production is explicitly selected in the current prompt, never inferred from
 * earlier messages. Ambiguous mixed-environment requests cannot use either path. */
export function databaseQueryPromptEnvironment(prompt:string):"production"|"development"|"ambiguous" {
 const production=/\bproduction\b|\blive\s+(?:database|data|records)\b|\bpublished\s+(?:application|app|database)\b/i.test(prompt);
 const development=/\bdevelopment\b|\bdev\s+(?:database|data|records)\b|\btest\s+(?:database|data|records)\b/i.test(prompt);
 return production?(development?"ambiguous":"production"):"development";
}
export type ZoeProductionQueryCard=Readonly<{projectId:string;command:ZoeDatabaseRecordQuery & {environment:"production"}}>;
/** Only the query description is durable. Never place returned rows in chat. */
export function readZoeProductionQueryCard(role:string,text:string,projectId:string):ZoeProductionQueryCard|null {
 if(role!=="assistant"||! /^[A-Za-z0-9_-]{4,128}$/.test(projectId)||!text.startsWith(PRODUCTION_DATABASE_QUERY_CARD_PREFIX)||text.length>2400)return null;
 try{const payload=JSON.parse(text.slice(PRODUCTION_DATABASE_QUERY_CARD_PREFIX.length));
  if(!payload||typeof payload!=="object"||Array.isArray(payload)||Object.keys(payload).sort().join(",")!=="command,projectId"||payload.projectId!==projectId)return null;
  const command=parseZoeDatabaseRecordQuery(JSON.stringify(payload.command));
  return command?.environment==="production"?{projectId,command:{...command,environment:"production"}}:null;
 }catch{return null;}
}
export function makeZoeProductionQueryCard(projectId:string,command:ZoeDatabaseRecordQuery):string {
 const text=PRODUCTION_DATABASE_QUERY_CARD_PREFIX+JSON.stringify({projectId,command});
 if(!readZoeProductionQueryCard("assistant",text,projectId))throw Error("DATABASE_QUERY_UNAVAILABLE");
 return text;
}
export function redactZoeDatabaseQueryContext(text:string):string {
 return text.startsWith(DATABASE_QUERY_REPLY_PREFIX)?DATABASE_QUERY_CONTEXT_TEXT:text.startsWith(PRODUCTION_DATABASE_QUERY_CARD_PREFIX)?PRODUCTION_DATABASE_QUERY_CONTEXT_TEXT:text;
}
