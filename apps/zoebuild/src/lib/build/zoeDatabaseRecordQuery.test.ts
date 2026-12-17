import {describe,expect,it,vi} from "vitest";
import {formatZoeDatabaseRecordQuery,parseZoeDatabaseRecordQuery,runZoeDatabaseRecordQuery,DATABASE_QUERY_CONTEXT_TEXT,databaseQueryPromptEnvironment,makeZoeProductionQueryCard,readZoeProductionQueryCard,PRODUCTION_DATABASE_QUERY_CONTEXT_TEXT} from "./zoeDatabaseRecordQuery";
import {parseDatabaseBrowserScope,type DatabaseBrowserResult} from "./projectDatabaseBrowserContract";
import {parseZoeSemanticIntent,zoeSemanticIntentSchema} from "./zoeSemanticIntent";
import {serializeZoeConversationHistory,deserializeZoeConversationHistory} from "./zoeConversationContext";
const command={table:"Products",limit:1,query:{filter:{column:"stock",operator:"lt" as const,value:"10"}}};
const encoded=JSON.stringify(command),binding="a".repeat(64);
const response:DatabaseBrowserResult={kind:"rows",table:"Products",offset:0,more:false,columnsTruncated:false,columns:[{name:"stock",type:"int4",preview:true},{name:"note",type:"text",preview:true}],rows:[["3","private ``` <img>\u202e"],["7","not displayed"]]};
const intent={action:"answer",pagePath:"none",provider:"",reply:"",runtimeSupport:"not-applicable",conversationMode:"act",clarificationChoices:[],connectorRequirements:[],databaseRecordCommand:"",databaseRecordQuery:encoded};
const parse=(v:unknown,enabled=true)=>parseZoeSemanticIntent(v,false,[],false,false,[],false,false,false,false,false,false,enabled);
function port(){return {authorize:vi.fn(async()=>true),observe:vi.fn(async()=>binding as string|null),admitRead:vi.fn(async()=>true),read:vi.fn(async():Promise<DatabaseBrowserResult>=>response)};}
describe("natural-language database record reads",()=>{
 it("parses bounded structured records without SQL, arbitrary environments or mutations",()=>{
  expect(parseZoeDatabaseRecordQuery(encoded)).toEqual(command);
  for(const raw of [{...command,environment:"verification"},{...command,environment:"development"},{...command,sql:"SELECT 1"},{...command,limit:21},{...command,limit:0},{...command,table:"_prisma_migrations"},{...command,query:{filter:{column:"stock",operator:"lt",value:"1; DROP"}}},{...command,query:{filters:[]}},{...command,query:{sort:{column:"id",direction:"desc;"}}}])expect(parseZoeDatabaseRecordQuery(JSON.stringify(raw))).toBeNull();
 });
 it("gates the classifier field and rejects mixed actions",()=>{
  expect(zoeSemanticIntentSchema(false,false,false,false,false,false,false,false,false,true).required).toContain("databaseRecordQuery");
  expect(zoeSemanticIntentSchema().required).not.toContain("databaseRecordQuery");
  expect(parse(intent).databaseRecordQuery).toEqual(command);
  expect(()=>parse(intent,false)).toThrow("BUILD_INTENT_INVALID");
  for(const patch of [{action:"edit"},{conversationMode:"discuss"},{runtimeSupport:"unsupported"},{reply:"invented"},{databaseRecordCommand:"mutate"},{agentImageGenerationRequired:true},{clarificationChoices:["yes","no"]},{connectorRequirements:[{connectorId:"shopify",capabilities:[],resourceHint:null}]}])expect(()=>parse({...intent,...patch})).toThrow("BUILD_INTENT_INVALID");
 });
 it("admits only bound first-page reads and no preparation or mutation",()=>{
  const scope={ownerId:"owner",projectId:"project",recordQueryBinding:binding};
  const request={action:"rows",table:"Products",offset:0,query:command.query};
  expect(parseDatabaseBrowserScope({...scope,request})).toEqual({...scope,request});
  for(const patch of [{request:{...request,offset:20}},{request:{action:"tables"}},{request:{action:"rows",table:"Products",offset:0,schemaOnly:true}},{request:{action:"rows",table:"Products",offset:0,prepareInsert:true}},{request:{action:"delete",table:"Products",token:"abc."+binding}},{request,schemaBinding:binding},{request,recordCommandBinding:binding},{request,recordQueryBinding:"wrong"}])expect(parseDatabaseBrowserScope({...scope,...patch})).toBeNull();
 });
 it("reads via the exact allocation and formats inert bounded previews",async()=>{
  const p=port(),result=await runZoeDatabaseRecordQuery(command,p);
  expect(p.read).toHaveBeenCalledWith({action:"rows",table:"Products",offset:0,query:command.query},binding);
  expect(p.authorize).toHaveBeenCalledTimes(3);expect(p.observe).toHaveBeenCalledTimes(3);
  expect(result.ok).toBe(true);if(!result.ok)throw Error("expected query result");
  expect(result.text).toContain("Showing 1 record(s)");expect(result.text).toContain("Additional matching records");expect(result.text).not.toContain("not displayed\"]");expect(result.text).not.toContain("<img>");expect(result.text).not.toContain("\u202e");expect(result.text.match(/```/g)).toHaveLength(2);
  const history=serializeZoeConversationHistory([{role:"assistant",text:result.text}]);expect(history[0]).not.toContain("private");expect(deserializeZoeConversationHistory(history)[0]?.text).toBe(DATABASE_QUERY_CONTEXT_TEXT);
  expect(deserializeZoeConversationHistory([JSON.stringify({role:"assistant",text:result.text})])[0]?.text).toBe(DATABASE_QUERY_CONTEXT_TEXT);
 });
 it("never dispatches after denial, rate limit or changed allocation",async()=>{
  for(const p of [(()=>{const p=port();p.authorize.mockResolvedValueOnce(false);return p;})(),(()=>{const p=port();p.admitRead.mockResolvedValueOnce(false);return p;})(),(()=>{const p=port();p.observe.mockResolvedValueOnce(binding).mockResolvedValueOnce("b".repeat(64));return p;})()]){expect((await runZoeDatabaseRecordQuery(command,p)).ok).toBe(false);expect(p.read).not.toHaveBeenCalled();}
 });
 it("discards a response after allocation or authorization changes",async()=>{
  const p=port();p.observe.mockResolvedValueOnce(binding).mockResolvedValueOnce(binding).mockResolvedValueOnce(null);expect((await runZoeDatabaseRecordQuery(command,p)).ok).toBe(false);expect(p.read).toHaveBeenCalledOnce();
  const denied=port();denied.authorize.mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(false);expect((await runZoeDatabaseRecordQuery(command,denied)).ok).toBe(false);
 });
 it("rejects mutation tokens, malformed responses and unsupported cell data",()=>{
  if(response.kind!=="rows")throw Error();
  for(const r of [{...response,table:"other"},{...response,offset:20},{...response,target:{token:"secret"}},{...response,rows:[["x"]]},{...response,columns:[{name:"stock",type:"int4",preview:false},response.columns[1]!]}])expect(formatZoeDatabaseRecordQuery(command,r)).toBeNull();
  expect(formatZoeDatabaseRecordQuery(command,{...response,rows:[]})).toContain("Showing 0 record(s)");
 });
});

it("prepares production query cards without dispatching or persisting record values",async()=>{
 const prod={...command,environment:"production" as const};
 expect(parseZoeDatabaseRecordQuery(JSON.stringify(prod))).toEqual(prod);
 expect(parse({...intent,databaseRecordQuery:JSON.stringify(prod)}).databaseRecordQuery).toEqual(prod);
 const p=port();expect((await runZoeDatabaseRecordQuery(prod,p)).ok).toBe(false);expect(p.read).not.toHaveBeenCalled();
 const card=makeZoeProductionQueryCard("project",prod);expect(readZoeProductionQueryCard("assistant",card,"project")).toEqual({projectId:"project",command:prod});
 expect(readZoeProductionQueryCard("user",card,"project")).toBeNull();expect(readZoeProductionQueryCard("assistant",card,"other")).toBeNull();
 expect(()=>makeZoeProductionQueryCard("project",command)).toThrow();
 expect(card).not.toContain("private");expect(card).not.toContain("rows");
 const history=serializeZoeConversationHistory([{role:"assistant",text:card}]);expect(deserializeZoeConversationHistory(history)[0]?.text).toBe(PRODUCTION_DATABASE_QUERY_CONTEXT_TEXT);
 expect(deserializeZoeConversationHistory([JSON.stringify({role:"assistant",text:card+" ".repeat(1000)})])[0]?.text).toBe(PRODUCTION_DATABASE_QUERY_CONTEXT_TEXT);
 expect(formatZoeDatabaseRecordQuery(prod,response)).toContain("Production database query result (read-only).");
});
it("requires a current explicit production selection and rejects mixed environments",()=>{
 for(const prompt of ["Show products in production", "Read the live database", "Show records in the published application"])expect(databaseQueryPromptEnvironment(prompt)).toBe("production");
 for(const prompt of ["Show products", "Show development records"])expect(databaseQueryPromptEnvironment(prompt)).toBe("development");
 expect(databaseQueryPromptEnvironment("Compare development and production records")).toBe("ambiguous");
});
