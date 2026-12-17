import {parseExplicitDatabaseRecord} from "./zoeDatabaseRecordCommand";
import {makeZoeChatInteraction} from "./zoeChatInteraction";

// A model proposal is presentation only. Only a separately submitted latest
// user command may enter the existing durable mutation journal.
export const DATABASE_RECORD_CANCEL="Cancel database record change";
export function normalizeDatabaseRecordProposal(value:unknown):string|null {
 if(typeof value!=="string"||value.length>2400)return null;
 const command=parseExplicitDatabaseRecord(value);if(!command||command.table.includes("`"))return null;
 // A single line, canonical JSON, no markdown fence or bidi control injection.
 const json=(data:unknown)=>JSON.stringify(data).replace(/[`\u202a-\u202e\u2066-\u2069]/g,c=>"\\u"+c.charCodeAt(0).toString(16).padStart(4,"0"));
 if(/[\u202a-\u202e\u2066-\u2069]/.test(command.table))return null;
 const environment=command.environment==="production"?"production":"development";
 const text=command.action==="insert"?`Insert record into ${environment} table "${command.table}": ${json(command.values)}`:command.action==="update"?`Update record in ${environment} table "${command.table}": ${json({...command.target,column:command.column,value:command.value})}`:`Delete record from ${environment} table "${command.table}": ${json({...command.target,confirm:true})}`;
 if(text.length>2400||JSON.stringify(parseExplicitDatabaseRecord(text))!==JSON.stringify(command))return null;
 return text;
}
export function databaseRecordProposalReply(projectId:string,proposal:string):string {
 const command=normalizeDatabaseRecordProposal(proposal);if(!command)throw Error("DATABASE_RECORD_PROPOSAL_INVALID");
 const production=parseExplicitDatabaseRecord(command)?.environment==="production";
 const question=production
  ? "Review this proposed live production database change. Nothing has been changed. It will be checked against the currently published application, exact row identity, publication fence and database permissions."
  : "Review this proposed development database change. Nothing has been changed. Table, primary key and permissions will be checked on submission. Production data and application source are not affected.";
 const confirmation=production?`Confirm production database change: ${command}`:command;
 if(confirmation.length<=240)return makeZoeChatInteraction({type:"clarification",projectId,question:question+(production?" Select the confirmation only if the table, row and value are correct; otherwise cancel.":" Select the command to fill the composer, then send it only if correct."),choices:[confirmation,DATABASE_RECORD_CANCEL]});
 return question+" Copy and submit the exact confirmation only if correct.\n\n```text\n"+confirmation+"\n```";
}
