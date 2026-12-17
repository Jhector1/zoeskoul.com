import {describe,expect,it} from "vitest";
import {databaseRecordProposalReply,DATABASE_RECORD_CANCEL,normalizeDatabaseRecordProposal} from "./zoeDatabaseRecordProposal";
import {parseExplicitDatabaseRecord} from "./zoeDatabaseRecordCommand";
import {readZoeChatInteraction} from "./zoeChatInteraction";
import {parseZoeSemanticIntent,zoeSemanticIntentSchema} from "./zoeSemanticIntent";
const insert='Insert record into development table "Products": [{"column":"name","value":"Keyboard"}]';
const update='Update record in development table "Products": {"keyColumn":"id","keyValue":"7","column":"name","value":null}';
const remove='Delete record from development table "Products": {"keyColumn":"id","keyValue":"7","confirm":true}';
const intent={action:"clarify",pagePath:"none",provider:"",reply:"",conversationMode:"act",runtimeSupport:"not-applicable",clarificationChoices:[],connectorRequirements:[],databaseRecordCommand:insert};
const parse=(value:unknown,enabled=true)=>parseZoeSemanticIntent(value,false,[],false,false,[],false,false,false,false,false,false,enabled);
describe("reviewable natural-language database proposals",()=>{
 it("round trips all three commands through the existing exact parser",()=>{
  for(const command of [insert,update,remove]){
   const normalized=normalizeDatabaseRecordProposal(command)!;
   expect(normalized).toBe(command);
   expect(parseExplicitDatabaseRecord(normalized)).toEqual(parseExplicitDatabaseRecord(command));
  }
 });
 it("exposes only an editable composer choice and cancellation, not an execution",()=>{
  const card=readZoeChatInteraction("assistant",databaseRecordProposalReply("project1",insert),"project1");
  expect(card?.type).toBe("clarification");
  if(card?.type!=="clarification")throw Error("missing review card");
  expect(card.choices).toEqual([insert,DATABASE_RECORD_CANCEL]);
  expect(card.question).toContain("Nothing has been changed");
  expect(card.question).toContain("then send it only if correct");
 });
 it("renders long commands for explicit review and escapes fence and bidi characters without altering the value",()=>{
  const value="x".repeat(180)+"```\u202e";
  const command='Insert record into development table "Products": '+JSON.stringify([{column:"name",value}]);
  const normalized=normalizeDatabaseRecordProposal(command)!;
  expect(normalized).not.toContain("```");
  expect(normalized).not.toContain("\u202e");
  expect(parseExplicitDatabaseRecord(normalized)).toEqual(parseExplicitDatabaseRecord(command));
  expect(databaseRecordProposalReply("project1",normalized)).toContain(normalized);
  expect(readZoeChatInteraction("assistant",databaseRecordProposalReply("project1",normalized),"project1")).toBeNull();
 });
 it("accepts production proposals but keeps them confirmation-gated",()=>{
  const production=insert.replace("development","production");
  expect(normalizeDatabaseRecordProposal(production)).toBe(production);
  expect(databaseRecordProposalReply("project1",production)).toContain("Confirm production database change:");
  expect(databaseRecordProposalReply("project1",production)).toContain("live production");
 });
 it("rejects SQL, unconfirmed deletion, protected table and invalid values",()=>{
  for(const command of ["INSERT INTO Products VALUES ('x')",remove.replace("true","false"),insert.replace("Products","_prisma_migrations"),insert.replace('"Keyboard"','42'),insert.replace("Products","bad`table"),insert.replace("Products","bad\u202etable")])expect(normalizeDatabaseRecordProposal(command)).toBeNull();
 });
 it("enables the structured proposal field only for the offered scope",()=>{
  const schema=zoeSemanticIntentSchema(false,false,false,false,false,false,false,false,false,true);
  expect(schema.required).toContain("databaseRecordCommand");
  expect(zoeSemanticIntentSchema().required).not.toContain("databaseRecordCommand");
  expect(parse(intent)).toEqual({action:"clarify",pagePath:"none",provider:"",reply:"",databaseRecordProposal:insert});
  expect(()=>parse(intent,false)).toThrow("BUILD_INTENT_INVALID");
 });
 it("rejects proposal injection into other actions, discussion, unsupported runtime, mixed edits and model-authored reply",()=>{
  for(const patch of [{action:"edit"},{action:"answer"},{conversationMode:"discuss"},{runtimeSupport:"unsupported"},{reply:"Already updated"},{clarificationChoices:["yes","no"]},{connectorRequirements:[{connectorId:"shopify",capabilities:[],resourceHint:null}]},{agentImageGenerationRequired:true},{databaseRecordCommand:"DROP TABLE Products"}])expect(()=>parse({...intent,...patch})).toThrow("BUILD_INTENT_INVALID");
 });
 it("preserves ordinary source edits and clarification responses",()=>{
  expect(parse({...intent,action:"edit",databaseRecordCommand:""})).toEqual({action:"edit",pagePath:"none",provider:"",reply:""});
  expect(parse({...intent,databaseRecordCommand:"",reply:"Which primary key?"})).toEqual({action:"clarify",pagePath:"none",provider:"",reply:"Which primary key?"});
 });
});
