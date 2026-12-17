import {parseDatabaseRecordMutation,parseDatabaseRecordTarget,validDatabaseIdentifier,type DatabaseRecordTarget,type DatabaseRecordInsert,type DatabaseBrowserRequest,type DatabaseBrowserResult} from "./projectDatabaseBrowserContract";
/** Only exact latest-user commands are executable. No model-generated SQL,
 * inferred selectors or values extracted from files. Production requires a
 * separately confirmed latest-user command at the admission boundary. */
type ZoeDatabaseEnvironment="development"|"production";
type ZoeDatabaseCommandEnvironment=Readonly<{environment:ZoeDatabaseEnvironment}>;
export type ZoeDatabaseInsertCommand=Readonly<{action:"insert";table:string;values:DatabaseRecordInsert["values"]}>&Partial<ZoeDatabaseCommandEnvironment>;
const prefix=/^(?:please\s+)?insert record into (development|production) table\b/i;
export function isExplicitDatabaseInsertRequest(prompt:string){return prefix.test(prompt.trim());}
export function parseExplicitDatabaseInsert(prompt:string):ZoeDatabaseInsertCommand|null{
 const m=/^(?:please\s+)?insert record into (development|production) table "([^"\r\n]+)":\s*(\[[\s\S]*\])$/i.exec(prompt.trim());
 if(!m||!validDatabaseIdentifier(m[2])||new TextEncoder().encode(m[3]!).length>3000)return null;
 let values:unknown;try{values=JSON.parse(m[3]!);}catch{return null;}
 const parsed=parseDatabaseRecordMutation({action:"insert",table:m[2],token:"fixture."+"0".repeat(64),values});
 return parsed?.action==="insert"?{action:"insert",table:parsed.table,values:parsed.values,...(m[1]!.toLowerCase()==="production"?{environment:"production" as const}:{})}:null;
}
export type ZoeDatabaseRecordCommand=(ZoeDatabaseInsertCommand|Readonly<{action:"update";table:string;target:DatabaseRecordTarget;column:string;value:string|null}>|Readonly<{action:"delete";table:string;target:DatabaseRecordTarget}>)&Partial<ZoeDatabaseCommandEnvironment>;
const recordPrefix=/^(?:please\s+)?(?:update record in|delete record from) (development|production) table\b/i;
export function isExplicitDatabaseRecordRequest(prompt:string){return isExplicitDatabaseInsertRequest(prompt)||recordPrefix.test(prompt.trim());}
export function parseExplicitDatabaseRecord(prompt:string):ZoeDatabaseRecordCommand|null {
 if(isExplicitDatabaseInsertRequest(prompt))return parseExplicitDatabaseInsert(prompt);
 const m=/^(?:please\s+)?(update record in|delete record from) (development|production) table "([^"\r\n]+)":\s*(\{[\s\S]*\})$/i.exec(prompt.trim());
 if(!m||!validDatabaseIdentifier(m[3])||new TextEncoder().encode(m[4]!).length>3000)return null;
 let raw:unknown;try{raw=JSON.parse(m[4]!);}catch{return null;}
 if(!raw||typeof raw!=="object"||Array.isArray(raw))return null;
 const r=raw as Record<string,unknown>,keys=Object.keys(r).sort().join(","),target=parseDatabaseRecordTarget({keyColumn:r.keyColumn,keyValue:r.keyValue});
 if(!target)return null;
 const token="fixture."+"0".repeat(64);
 const environment=m[2]!.toLowerCase()==="production"?({environment:"production" as const}):{};
 if(m[1]!.toLowerCase()==="update record in"&&keys==="column,keyColumn,keyValue,value"){
  const parsed=parseDatabaseRecordMutation({action:"update",table:m[3],token,column:r.column,value:r.value});
  return parsed?.action==="update"?{action:"update",table:parsed.table,target,column:parsed.column,value:parsed.value,...environment}:null;
 }
 if(m[1]!.toLowerCase()==="delete record from"&&keys==="confirm,keyColumn,keyValue"&&r.confirm===true)return {action:"delete",table:m[3],target,...environment};
 return null;
}
const productionConfirmation=/^confirm production database change:\s*/i;
export function isExplicitDatabaseRecordConfirmation(prompt:string){return productionConfirmation.test(prompt.trim());}
export function parseExplicitDatabaseRecordConfirmation(prompt:string):ZoeDatabaseRecordCommand|null{
 if(!isExplicitDatabaseRecordConfirmation(prompt))return null;
 const command=parseExplicitDatabaseRecord(prompt.trim().replace(productionConfirmation,""));
 return command?.environment==="production"?command:null;
}
export type DatabaseCommandOutcome="succeeded"|"rejected"|"unconfirmed";
export type DatabaseCommandClaim="claimed"|"pending"|"succeeded"|"rejected";
/** A cross-database command is deliberately AT-MOST-ONCE dispatched, not
 * exactly-once committed. A lost acknowledgement stays pending and is never
 * replayed. No record values, references or credentials are stored in the receipt. */
export async function runDatabaseRecordCommand(command:ZoeDatabaseRecordCommand,port:Readonly<{
 claim:()=>Promise<DatabaseCommandClaim>;
 settle:(outcome:"succeeded"|"rejected")=>Promise<void>;
 authorize:()=>Promise<void>;
 observe:()=>Promise<string|null>;
 request:(request:DatabaseBrowserRequest,binding:string)=>Promise<DatabaseBrowserResult>;
}>):Promise<DatabaseCommandOutcome>{
 const claim=await port.claim();
 if(claim!=="claimed")return claim==="pending"?"unconfirmed":claim;
 let dispatched=false;
 try{
  await port.authorize();const binding=await port.observe();
  if(!binding||! /^[a-f0-9]{64}$/.test(binding))throw Error("DATABASE_COMMAND_UNAVAILABLE");
  const prep=await port.request(command.action==="insert"?{action:"rows",table:command.table,offset:0,prepareInsert:true}:{action:"rows",table:command.table,offset:0,prepareTarget:command.target},binding);
  if(prep.kind!=="rows"||prep.table!==command.table||prep.offset!==0||prep.more!==false||!Array.isArray(prep.rows)||prep.rows.length||prep.editing!==undefined)throw Error("DATABASE_COMMAND_UNAVAILABLE");
  const mutation=command.action==="insert"&&prep.target===undefined&&prep.inserting?parseDatabaseRecordMutation({action:"insert",table:command.table,values:command.values,token:prep.inserting.token}):command.action!=="insert"&&prep.inserting===undefined&&prep.target?parseDatabaseRecordMutation(command.action==="update"?{action:command.action,table:command.table,token:prep.target.token,column:command.column,value:command.value}:{action:command.action,table:command.table,token:prep.target.token}):null;
  if(!mutation||mutation.action!==command.action)throw Error("DATABASE_COMMAND_INVALID");
  await port.authorize();if(await port.observe()!==binding)throw Error("DATABASE_COMMAND_SCOPE_CHANGED");
  dispatched=true;
  const result=await port.request(mutation,binding);
  if(result.kind!==command.action)return "unconfirmed";
  const changed=result.kind==="update"?result.updated:result.kind==="insert"||result.kind==="delete"?result.changed:undefined;
  if(typeof changed!=="boolean")return "unconfirmed";
  const outcome=changed?"succeeded":"rejected";
  await port.settle(outcome);return outcome;
 }catch{
  if(dispatched)return "unconfirmed";
  // This branch has not dispatched a mutation; a terminal rejection is safe.
  try{await port.settle("rejected");return "rejected";}catch{return "unconfirmed";}
 }
}
// Keep the accepted INSERT entry point as an alias, not a separate engine.
export const runDatabaseInsertCommand=runDatabaseRecordCommand;
export function databaseRecordOutcomeText(action:ZoeDatabaseRecordCommand["action"],outcome:DatabaseCommandOutcome,environment:ZoeDatabaseEnvironment="development"){
 if(action==="insert")return databaseInsertOutcomeText(outcome,environment);
 const word=action==="update"?"update":"deletion",past=action==="update"?"Updated":"Deleted";
 const label=environment==="production"?"production":"development";
 return outcome==="succeeded"?`${past} one record in the ${label} database. Application source was not changed. Refresh Manage → Databases to view the current data.`:outcome==="rejected"?`The ${label} record ${word} was rejected. No change was confirmed. Check the exact primary key, constraints and permissions in Manage → Databases.`:`The ${label} record ${word} could not be confirmed. It will not be automatically repeated. Refresh Manage → Databases and review the current data before submitting another command.`;
}
export function databaseInsertOutcomeText(outcome:DatabaseCommandOutcome,environment:ZoeDatabaseEnvironment="development"){
 const label=environment==="production"?"production":"development";
 return outcome==="succeeded"?`Inserted one record in the ${label} database. Application source was not changed. Refresh Manage → Databases to view the current data.`:outcome==="rejected"?`The ${label} record insertion was rejected. No record insertion was confirmed. Check required columns and permissions in Manage → Databases.`:`The ${label} record insertion could not be confirmed. It will not be automatically repeated. Refresh Manage → Databases before submitting a new insertion.`;
}
