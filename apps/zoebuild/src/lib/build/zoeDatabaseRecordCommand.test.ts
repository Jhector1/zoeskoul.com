import {describe,it,expect,vi} from "vitest";
import {isExplicitDatabaseInsertRequest,parseExplicitDatabaseInsert,runDatabaseInsertCommand,databaseInsertOutcomeText,parseExplicitDatabaseRecord,parseExplicitDatabaseRecordConfirmation,isExplicitDatabaseRecordConfirmation,isExplicitDatabaseRecordRequest,runDatabaseRecordCommand,databaseRecordOutcomeText,type DatabaseCommandClaim} from "./zoeDatabaseRecordCommand";
import {parseDatabaseBrowseRequest,parseDatabaseBrowserScope,parseProductionDatabaseBrowserRequest,type DatabaseBrowserRequest,type DatabaseBrowserResult} from "./projectDatabaseBrowserContract";
const prompt='Insert record into development table "Products": [{"column":"name","value":"Keyboard"}]';
const command=parseExplicitDatabaseInsert(prompt)!;
const binding="a".repeat(64),token="fixture."+"b".repeat(64);
const prepared={kind:"rows" as const,table:"Products",columns:[{name:"name",type:"text",preview:true}],rows:[],offset:0,more:false,columnsTruncated:false,inserting:{token,columns:[{name:"name",type:"text",required:true,nullable:false,defaulted:false}]}};
const fixture=()=>({claim:vi.fn(async():Promise<DatabaseCommandClaim>=>"claimed"),settle:vi.fn(async(_outcome:"succeeded"|"rejected")=>{}),authorize:vi.fn(async()=>{}),observe:vi.fn(async():Promise<string|null>=>binding),request:vi.fn(async(r:DatabaseBrowserRequest,_binding:string):Promise<DatabaseBrowserResult>=>r.action==="rows"?prepared:{kind:"insert",changed:true})});
describe("explicit data-only insert command",()=>{
 it("admits exact latest-user command and validates values through the canonical contract",()=>{
  expect(command).toEqual({action:"insert",table:"Products",values:[{column:"name",value:"Keyboard"}]});
  expect(parseExplicitDatabaseInsert('Please insert record into development table "Products": []')).toEqual({action:"insert",table:"Products",values:[]});
  expect(parseExplicitDatabaseInsert(prompt.replace('"Keyboard"','null'))?.values).toEqual([{column:"name",value:null}]);
  expect(parseExplicitDatabaseInsert(prompt.replace("development","production"))).toEqual({...command,environment:"production"});
  for(const text of ["Discuss: "+prompt,prompt+" and delete another record",prompt.replace("Products","_prisma_migrations"),prompt.replace('"Keyboard"','42'),prompt.replace('"Keyboard"',JSON.stringify("x".repeat(513))),prompt.replace('}]','},{"column":"name","value":"duplicate"}]')])expect(parseExplicitDatabaseInsert(text)).toBeNull();
  expect(isExplicitDatabaseInsertRequest('Insert record into development table Products')).toBe(true);
 });
 it("scopes preparation and writes separately from schema-only reads",()=>{
  const base={ownerId:"owner",projectId:"project"},prep={action:"rows",table:"Products",offset:0,prepareInsert:true},mutation={...command,token};
  expect(parseDatabaseBrowseRequest(prep)).toBeNull();
  expect(parseDatabaseBrowserScope({...base,request:prep})).toBeNull();
  expect(parseDatabaseBrowserScope({...base,request:prep,schemaBinding:binding})).toBeNull();
  expect(parseDatabaseBrowserScope({...base,request:prep,recordCommandBinding:binding})?.request).toEqual(prep);
  expect(parseDatabaseBrowserScope({...base,request:mutation,recordCommandBinding:binding})?.request).toEqual(mutation);
  expect(parseDatabaseBrowserScope({...base,request:mutation,schemaBinding:binding})).toBeNull();
  expect(parseDatabaseBrowserScope({...base,request:mutation,recordCommandBinding:binding,schemaBinding:binding})).toBeNull();
  expect(parseDatabaseBrowserScope({...base,request:{action:"delete",table:"Products",token},recordCommandBinding:binding})?.request).toEqual({action:"delete",table:"Products",token});
  expect(parseDatabaseBrowserScope({...base,request:{...prep,offset:20},recordCommandBinding:binding})).toBeNull();
 });
 it("reserves before any IO and executes exactly one canonical insertion",async()=>{
  const f=fixture();expect(await runDatabaseInsertCommand(command,f)).toBe("succeeded");
  expect(f.request.mock.calls).toEqual([[{action:"rows",table:"Products",offset:0,prepareInsert:true},binding],[{...command,token},binding]]);
  expect(f.claim.mock.invocationCallOrder[0]).toBeLessThan(f.request.mock.invocationCallOrder[0]!);
  expect(f.settle).toHaveBeenCalledExactlyOnceWith("succeeded");expect(f.authorize).toHaveBeenCalledTimes(2);
 });
 it("never dispatches a replay after pending, succeeded or rejected",async()=>{
  for(const state of ["pending","succeeded","rejected"] as const){const f=fixture();f.claim.mockResolvedValue(state);expect(await runDatabaseInsertCommand(command,f)).toBe(state==="pending"?"unconfirmed":state);expect(f.request).not.toHaveBeenCalled();expect(f.settle).not.toHaveBeenCalled();}
 });
 it("refuses changed allocation, row values and unexpected references in preparation",async()=>{
  const f=fixture();f.observe.mockResolvedValueOnce(binding).mockResolvedValueOnce("c".repeat(64));expect(await runDatabaseInsertCommand(command,f)).toBe("rejected");expect(f.request).toHaveBeenCalledTimes(1);expect(f.settle).toHaveBeenCalledWith("rejected");
  const g=fixture();g.request.mockResolvedValueOnce({...prepared,rows:[["private value"]]});expect(await runDatabaseInsertCommand(command,g)).toBe("rejected");expect(g.request).toHaveBeenCalledTimes(1);
 });
 it("retains a pending receipt on lost acknowledgement or settlement failure",async()=>{
  const f=fixture();f.request.mockResolvedValueOnce(prepared).mockRejectedValueOnce(Error("lost acknowledgement"));expect(await runDatabaseInsertCommand(command,f)).toBe("unconfirmed");expect(f.settle).not.toHaveBeenCalled();
  const g=fixture();g.settle.mockRejectedValue(Error("journal unavailable"));expect(await runDatabaseInsertCommand(command,g)).toBe("unconfirmed");expect(g.request).toHaveBeenCalledTimes(2);
  f.claim.mockResolvedValue("pending");expect(await runDatabaseInsertCommand(command,f)).toBe("unconfirmed");expect(f.request).toHaveBeenCalledTimes(2);
 });
 it("distinguishes a definite refusal from an unknown outcome",async()=>{
  const f=fixture();f.request.mockResolvedValueOnce(prepared).mockResolvedValueOnce({kind:"insert",changed:false});expect(await runDatabaseInsertCommand(command,f)).toBe("rejected");expect(f.settle).toHaveBeenCalledWith("rejected");
  expect(databaseInsertOutcomeText("unconfirmed")).toContain("not be automatically repeated");expect(databaseInsertOutcomeText("succeeded")).toContain("source was not changed");
 });
});

describe("exact-key data-only update and delete commands",()=>{
 const update='Update record in development table "Products": {"keyColumn":"id","keyValue":"7","column":"name","value":"Updated"}';
 const remove='Delete record from development table "Products": {"keyColumn":"id","keyValue":"7","confirm":true}';
 const target={keyColumn:"id",keyValue:"7"};
 const updateCommand=parseExplicitDatabaseRecord(update)!;
 const deleteCommand=parseExplicitDatabaseRecord(remove)!;
 const targetPrep={...prepared,inserting:undefined,target:{token}};
 it("accepts exact commands only, requiring explicit delete confirmation and exact selectors",()=>{
  expect(updateCommand).toEqual({action:"update",table:"Products",target,column:"name",value:"Updated"});
  expect(deleteCommand).toEqual({action:"delete",table:"Products",target});
  expect(isExplicitDatabaseRecordRequest(update)).toBe(true);expect(isExplicitDatabaseRecordRequest(remove)).toBe(true);
  for(const invalid of [remove.replace("true","false"),remove.replace(',"confirm":true',''),remove.replace('"7"','7'),remove.replace('"7"',JSON.stringify("x".repeat(129))),remove+" and another",update.replace('"Updated"','42'),update.replace('"id"','"_prisma_migrations"'),update.replace('"7"','null'),"Discuss: "+update])expect(parseExplicitDatabaseRecord(invalid)).toBeNull();
  expect(parseExplicitDatabaseRecord(prompt)).toEqual(command);
 });
 it("requires a separate explicit confirmation for production commands",()=>{
  const proposal='Update record in production table "Products": {"keyColumn":"id","keyValue":"7","column":"name","value":"Updated"}';
  expect(parseExplicitDatabaseRecord(proposal)).toMatchObject({environment:"production",action:"update"});
  expect(isExplicitDatabaseRecordConfirmation(`Confirm production database change: ${proposal}`)).toBe(true);
  expect(parseExplicitDatabaseRecordConfirmation(`Confirm production database change: ${proposal}`)).toMatchObject({environment:"production",action:"update"});
  expect(parseExplicitDatabaseRecordConfirmation(proposal)).toBeNull();
 });
 it("admits only private, bound target preparation, never a browser or schema request",()=>{
  const base={ownerId:"owner",projectId:"project"},prep={action:"rows",table:"Products",offset:0,prepareTarget:target};
  expect(parseDatabaseBrowseRequest(prep)).toBeNull();expect(parseDatabaseBrowserScope({...base,request:prep})).toBeNull();expect(parseDatabaseBrowserScope({...base,request:prep,schemaBinding:binding})).toBeNull();
  expect(parseDatabaseBrowserScope({...base,request:prep,recordCommandBinding:binding})?.request).toEqual(prep);
  for(const invalid of [{...prep,offset:20},{...prep,prepareInsert:true},{...prep,query:{search:"x"}},{...prep,prepareTarget:{...target,where:"1=1"}}])expect(parseDatabaseBrowserScope({...base,request:invalid,recordCommandBinding:binding})).toBeNull();
 });
 it("uses one reserved mutation, strips target selector, and dispatches only the canonical signed operation",async()=>{
  for(const [cmd,result,mutation] of [[updateCommand,{kind:"update",updated:true},{action:"update",table:"Products",token,column:"name",value:"Updated"}],[deleteCommand,{kind:"delete",changed:true},{action:"delete",table:"Products",token}]] as const){
   const f=fixture();f.request.mockResolvedValueOnce(targetPrep).mockResolvedValueOnce(result);expect(await runDatabaseRecordCommand(cmd,f)).toBe("succeeded");
   expect(f.request.mock.calls).toEqual([[{action:"rows",table:"Products",offset:0,prepareTarget:target},binding],[mutation,binding]]);expect(f.settle).toHaveBeenCalledExactlyOnceWith("succeeded");
  }
 });
 it("rejects missing target, record-bearing response and allocation drift before dispatch",async()=>{
  for(const prep of [{...targetPrep,target:undefined},{...targetPrep,rows:[["private"]]},{...targetPrep,inserting:prepared.inserting}]){const f=fixture();f.request.mockResolvedValueOnce(prep);expect(await runDatabaseRecordCommand(updateCommand,f)).toBe("rejected");expect(f.request).toHaveBeenCalledTimes(1);}
  const f=fixture();f.request.mockResolvedValueOnce(targetPrep);f.observe.mockResolvedValueOnce(binding).mockResolvedValueOnce("c".repeat(64));expect(await runDatabaseRecordCommand(deleteCommand,f)).toBe("rejected");expect(f.request).toHaveBeenCalledTimes(1);
 });
 it("retains an uncertain receipt after a lost delete acknowledgement and never redispatches",async()=>{
  const f=fixture();f.request.mockResolvedValueOnce(targetPrep).mockRejectedValueOnce(Error("lost"));expect(await runDatabaseRecordCommand(deleteCommand,f)).toBe("unconfirmed");expect(f.settle).not.toHaveBeenCalled();f.claim.mockResolvedValue("pending");expect(await runDatabaseRecordCommand(deleteCommand,f)).toBe("unconfirmed");expect(f.request).toHaveBeenCalledTimes(2);expect(databaseRecordOutcomeText("delete","unconfirmed")).toContain("not be automatically repeated");
 });
});

it("allows exact preparation only in a private production command envelope",()=>{
 const prep={action:"rows",table:"Products",offset:0,prepareTarget:{keyColumn:"id",keyValue:"7"}};
 const envelope={environment:"production",editMode:true,commandPreparation:true,request:prep};
 expect(parseProductionDatabaseBrowserRequest(envelope)).toBeNull();
 expect(parseDatabaseBrowserScope({ownerId:"owner",projectId:"project",...envelope})?.request).toEqual(prep);
 expect(parseDatabaseBrowserScope({ownerId:"owner",projectId:"project",...envelope,request:{...prep,query:{search:"x"}}})).toBeNull();
 expect(parseDatabaseBrowserScope({ownerId:"owner",projectId:"project",...envelope,request:{action:"delete",table:"Products",token}})).toBeNull();
});
