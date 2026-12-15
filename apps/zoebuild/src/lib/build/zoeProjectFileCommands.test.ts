import {describe,it,expect,vi,beforeEach} from "vitest";
import {readFileSync} from "node:fs";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {parseExplicitProjectFileCommand} from "./zoeProjectFileCommandContract";
const f=vi.hoisted(()=>({writable:vi.fn(),organize:vi.fn(),lock:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("./prismaBuildMediaCatalog",()=>({requireWritableMediaProject:f.writable}));
vi.mock("./projectFileOrganization",()=>({organizeOwnedProjectFileInTransaction:f.organize}));
vi.mock("./zoeAgentExecution",()=>({lockZoeAgentCommitExecution:f.lock,ZoeAgentExecutionError:class extends Error{constructor(readonly code:string){super(code);}}}));
import {applyExplicitProjectFileCommand,commitDurableProjectFileCommand} from "./zoeProjectFileCommands";
const scope={ownerId:"owner",buildProjectId:"project"};
const rootId="12345678-1234-4234-8234-123456789abc";
const execution={...scope,executionId:rootId,baseVersion:2,operationId:`zb:edit:project:${rootId}`};
const folder={id:`folder_${"a".repeat(32)}`,parentId:"",name:"Documents"};
const asset={id:`asset_${"b".repeat(32)}`,mimeType:"text/csv",originalFileName:"inventory.csv",displayName:null,folderId:folder.id,trashedAt:null as Date|null};
const command=parseExplicitProjectFileCommand('Rename file "Documents/inventory.csv" to "stock.csv"')!;
function fixture(){
 const meta:Record<string,unknown>={kind:"zoe-agent-execution-v1",userId:scope.ownerId,operationId:execution.operationId,sourceVersion:execution.baseVersion,recoveryRoot:rootId};
 const raw=vi.fn(async(_sql:TemplateStringsArray,payload:string)=>{Object.assign(meta,JSON.parse(payload));return 1;});
 const tx={buildRun:{findUnique:vi.fn(async()=>({buildProjectId:scope.buildProjectId,operation:"ai_edit",meta}))},buildProjectFileFolder:{findFirst:vi.fn(async()=>folder)},buildMediaAsset:{findMany:vi.fn(async()=>[asset])},$executeRaw:raw};
 const transaction=vi.fn(async(fn:(t:Prisma.TransactionClient)=>Promise<unknown>,_opts:unknown)=>fn(tx as unknown as Prisma.TransactionClient));
 const client={$transaction:transaction} as unknown as PrismaClient;
 return {tx,transaction,client,meta,check:vi.fn(async()=>{}),db:tx as unknown as Prisma.TransactionClient};
}
beforeEach(()=>{vi.resetAllMocks();});
describe("explicit private file commands",()=>{
 it("dispatches only the original admitted prompt before semantic model classification",()=>{
  const source=readFileSync(new URL("./zoeAssistantIntentService.ts",import.meta.url),"utf8");
  expect(source).toContain('binding.grant.body.prompt.trim()!==prompt');
  expect(source.indexOf('const fileCommand=parseExplicitProjectFileCommand(prompt)')).toBeLessThan(source.indexOf('transport.generateJsonText'));
  expect(source).toContain('execution.commitProjectFileCommand(fileCommand)');
  expect(source).toContain('authorityUnavailable=true;\n          return result(requestId,{ok:false,code:"BUILD_FILE_COMMAND_UNCONFIRMED"');
 });
 it("accepts bounded quoted instructions and refuses hypothetical or broad destructive requests",()=>{
  expect(command).toEqual({action:"renameAsset",path:"Documents/inventory.csv",name:"stock.csv"});
  expect(parseExplicitProjectFileCommand('Delete file "inventory.csv"')).toEqual({action:"trashAsset",path:"inventory.csv"});
  expect(parseExplicitProjectFileCommand('Move file "inventory.csv" into folder "/"')).toEqual({action:"moveAsset",path:"inventory.csv",folder:"/"});
  expect(parseExplicitProjectFileCommand('Create folder "Documents/Reports"')).toEqual({action:"createFolder",path:"Documents/Reports"});
  for(const prompt of ['What if I delete file "inventory.csv"?','Delete all files','Delete file "*.csv"','Delete file "../x.csv"','Permanently delete file "inventory.csv"','Delete file "x.csv" and delete project','Rename file "x.csv" to "../x.csv"'])expect(parseExplicitProjectFileCommand(prompt)).toBeNull();
 });
 it("resolves an exact scoped path and delegates to the shared organization service",async()=>{
  const x=fixture();expect(await applyExplicitProjectFileCommand(x.db,scope,command)).toContain("Renamed");
  expect(x.tx.buildProjectFileFolder.findFirst).toHaveBeenCalledWith({where:{...scope,parentId:"",name:"Documents",trashRootId:null},select:{id:true,parentId:true,name:true}});
  expect(x.tx.buildMediaAsset.findMany).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({...scope,folderId:folder.id,trashedAt:null})}));
  expect(f.organize).toHaveBeenCalledWith(x.db,scope,{action:"organizeAsset",assetId:asset.id,expected:{folderId:folder.id,displayName:null},next:{folderId:folder.id,displayName:"stock.csv"}});
 });
 it("refuses ambiguous or absent targets before mutation",async()=>{
  const x=fixture();x.tx.buildMediaAsset.findMany.mockResolvedValueOnce([asset,{...asset,id:`asset_${"c".repeat(32)}`}]);
  await expect(applyExplicitProjectFileCommand(x.db,scope,command)).rejects.toMatchObject({code:"BUILD_PROJECT_FILE_NAME_AMBIGUOUS"});
  x.tx.buildMediaAsset.findMany.mockResolvedValueOnce([]);await expect(applyExplicitProjectFileCommand(x.db,scope,command)).rejects.toMatchObject({status:404});
  expect(f.organize).not.toHaveBeenCalled();
 });
 it("deletes only by reversible trash and restores using the retained timestamp",async()=>{
  const x=fixture();const expected={folderId:folder.id,displayName:null};
  await applyExplicitProjectFileCommand(x.db,scope,parseExplicitProjectFileCommand('Delete file "inventory.csv"')!);
  expect(f.organize).toHaveBeenLastCalledWith(x.db,scope,{action:"trashAsset",assetId:asset.id,expected});
  const date=new Date("2026-12-14T00:00:00.000Z");x.tx.buildMediaAsset.findMany.mockResolvedValueOnce([{...asset,trashedAt:date}]);
  await applyExplicitProjectFileCommand(x.db,scope,parseExplicitProjectFileCommand('Restore file "inventory.csv"')!);
  expect(f.organize).toHaveBeenLastCalledWith(x.db,scope,{action:"restoreAsset",assetId:asset.id,expected,trashedAt:date.toISOString()});
 });
 it("returns the original receipt across worker epochs without resolving names again",async()=>{
  const x=fixture();const first=await commitDurableProjectFileCommand(x.client,execution,rootId,command,x.check);
  expect(x.transaction).toHaveBeenCalledWith(expect.any(Function),{isolationLevel:"Serializable"});
  expect(x.meta.fileCommandReceipt).toMatchObject({digest:expect.stringMatching(/^[a-f0-9]{64}$/),text:first});
  const recovered={...execution,executionId:"22345678-1234-4234-8234-123456789abc"};
  expect(await commitDurableProjectFileCommand(x.client,recovered,rootId,command,x.check)).toBe(first);
  expect(f.organize).toHaveBeenCalledOnce();expect(x.tx.buildMediaAsset.findMany).toHaveBeenCalledOnce();
  await expect(commitDurableProjectFileCommand(x.client,recovered,rootId,parseExplicitProjectFileCommand('Delete file "inventory.csv"')!,x.check)).rejects.toMatchObject({code:"AGENT_EXECUTION_SCOPE_CHANGED"});
 });
 it("fails closed on an invalid root or stopped execution",async()=>{
  const x=fixture();f.lock.mockRejectedValueOnce(Error("STOP"));
  await expect(commitDurableProjectFileCommand(x.client,execution,rootId,command,x.check)).rejects.toThrow("STOP");
  x.meta.userId="other";await expect(commitDurableProjectFileCommand(x.client,execution,rootId,command,x.check)).rejects.toMatchObject({code:"AGENT_EXECUTION_SCOPE_CHANGED"});
  expect(f.organize).not.toHaveBeenCalled();expect(x.tx.$executeRaw).not.toHaveBeenCalled();
 });
});
