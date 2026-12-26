import {describe,it,expect,vi,beforeEach} from "vitest";
import {readFileSync} from "node:fs";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {PROJECT_FILE_ORGANIZATION_SELECTION_LIMIT,parseFileOrganizationCommand} from "./projectFileOrganizationContract";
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
 it("routes private library replacement through the same organization transaction as Files",async()=>{
  const x=fixture(),source={...asset,mimeType:"image/png",originalFileName:"old.png"},replacement={...source,id:`asset_${"c".repeat(32)}`,originalFileName:"new.png"};
  x.tx.buildMediaAsset.findMany.mockResolvedValueOnce([source]).mockResolvedValueOnce([replacement]);
  const command=parseExplicitProjectFileCommand('Replace library image "Documents/old.png" with "Documents/new.png"')!;
  expect(command.action).toBe("replaceLibraryImage");
  expect(parseExplicitProjectFileCommand('Replace library file "Notes.txt" with "New.txt"')).toEqual({action:"replaceLibraryAsset",path:"Notes.txt",replacementPath:"New.txt"});
  expect(await commitDurableProjectFileCommand(x.client,execution,rootId,command,x.check)).toContain("Application source and AI credits are unchanged.");
  expect(f.organize).toHaveBeenCalledWith(x.db,scope,{action:"replaceLibraryImage",sourceAssetId:source.id,replacementAssetId:replacement.id,sourceExpected:{folderId:folder.id,displayName:null},replacementExpected:{folderId:folder.id,displayName:null}},{execution});
  expect(parseExplicitProjectFileCommand('Replace library image "source:public/old.png" with "Documents/new.png"')).toBeNull();
 });
 it("accepts only exact folder move, trash and restore commands",()=>{
  expect(parseExplicitProjectFileCommand('Move folder "Documents/Reports" to folder "/"')).toEqual({action:"moveFolder",path:"Documents/Reports",folder:"/"});
  expect(parseExplicitProjectFileCommand('Delete folder "Documents"')).toEqual({action:"trashFolder",path:"Documents"});
  expect(parseExplicitProjectFileCommand('Restore folder "Documents"')).toEqual({action:"restoreFolder",path:"Documents"});
  for(const prompt of ['Trash folder "/"','Move folder "Documents" to "../Other"','Trash folder "*"','Permanently delete folder "Documents"','Restore folder "Documents" and trash folder "Other"'])expect(parseExplicitProjectFileCommand(prompt)).toBeNull();
 });
 it("moves a folder via the same selection transaction as the manual UI",async()=>{
  const x=fixture(),destination={id:`folder_${"c".repeat(32)}`,parentId:"",name:"Reports"};
  x.tx.buildProjectFileFolder.findFirst.mockResolvedValueOnce(folder).mockResolvedValueOnce(destination);
  await applyExplicitProjectFileCommand(x.db,scope,parseExplicitProjectFileCommand('Move folder "Documents" to folder "Reports"')!);
  expect(f.organize).toHaveBeenCalledWith(x.db,scope,{action:"moveSelection",parentId:destination.id,folders:[folder],assets:[]});
 });
 it("trashes a subtree once via the canonical selection service and durable receipt",async()=>{
  const x=fixture(),command=parseExplicitProjectFileCommand('Trash folder "Documents"')!;
  const first=await commitDurableProjectFileCommand(x.client,execution,rootId,command,x.check);
  expect(first).toContain("and its contents to Trash");
  expect(x.transaction).toHaveBeenCalledWith(expect.any(Function),{isolationLevel:"Serializable",timeout:15000});
  expect(f.organize).toHaveBeenCalledWith(x.db,scope,{action:"trashSelection",folders:[folder],assets:[]},{execution});
  expect(await commitDurableProjectFileCommand(x.client,execution,rootId,command,x.check)).toBe(first);
  expect(f.organize).toHaveBeenCalledOnce();
  expect(x.tx.buildProjectFileFolder.findFirst).toHaveBeenCalledOnce();
 });
 it("restores only an exact owner-scoped retained trash root with its original timestamp",async()=>{
  const x=fixture(),date=new Date("2026-12-14T00:00:00.000Z"),retained={...folder,trashRootId:folder.id,trashedAt:date};
  x.tx.buildProjectFileFolder.findFirst.mockResolvedValueOnce(retained);
  const command=parseExplicitProjectFileCommand('Restore folder "Documents"')!;
  await applyExplicitProjectFileCommand(x.db,scope,command);
  expect(x.tx.buildProjectFileFolder.findFirst).toHaveBeenCalledWith({where:{...scope,parentId:"",name:"Documents",trashedAt:{not:null}},select:{id:true,parentId:true,name:true,trashRootId:true,trashedAt:true}});
  expect(f.organize).toHaveBeenCalledWith(x.db,scope,{action:"restoreFolder",expected:folder,trashedAt:date.toISOString()});
  f.organize.mockClear();
  const descendant={...retained,trashRootId:`folder_${"d".repeat(32)}`};
  x.tx.buildProjectFileFolder.findFirst.mockResolvedValueOnce(descendant);
  await expect(applyExplicitProjectFileCommand(x.db,scope,command)).rejects.toMatchObject({status:404});
  expect(f.organize).not.toHaveBeenCalled();
 });
 it("parses only explicit bounded typed selections and rejects malformed or broad requests",()=>{
  expect(parseExplicitProjectFileCommand('Move selection file "Documents/a,b.txt", folder "Documents/Reports" to folder "/"')).toEqual({action:"moveSelection",items:[{kind:"file",path:"Documents/a,b.txt"},{kind:"folder",path:"Documents/Reports"}],folder:"/"});
  for(const prompt of ['Trash selection all files','Trash selection file "*.txt"','Trash selection folder "/"','Trash selection file "a.txt", ','Trash selection file "a.txt", file "a.txt"','Trash selection file "source:public/a.txt"','Trash selection file "a.txt" and delete project','Move selection file "a.txt" to folder "../bad"'])expect(parseExplicitProjectFileCommand(prompt)).toBeNull();
  const selection=Array.from({length:PROJECT_FILE_ORGANIZATION_SELECTION_LIMIT},(_,i)=>`file "f${i}.txt"`).join(", ");
  expect(parseExplicitProjectFileCommand(`Trash selection ${selection}`)?.action).toBe("trashSelection");
  expect(parseExplicitProjectFileCommand(`Trash selection ${selection}, file "extra.txt"`)).toBeNull();
 });
 it("moves a mixed sibling selection using exactly one canonical transaction",async()=>{
  const x=fixture(),child={id:`folder_${"c".repeat(32)}`,parentId:folder.id,name:"Reports"};
  x.tx.buildProjectFileFolder.findFirst.mockResolvedValueOnce(folder).mockResolvedValueOnce(folder).mockResolvedValueOnce(child);
  const cmd=parseExplicitProjectFileCommand('Move selection file "Documents/inventory.csv", folder "Documents/Reports" to folder "/"')!;
  await applyExplicitProjectFileCommand(x.db,scope,cmd);
  const expected={action:"moveSelection",parentId:"",folders:[child],assets:[{assetId:asset.id,expected:{folderId:folder.id,displayName:null}}]};
  expect(parseFileOrganizationCommand(expected)).toEqual(expected);
  expect(f.organize).toHaveBeenCalledExactlyOnceWith(x.db,scope,expected);
 });
 it("replays a batch trash receipt without resolving or mutating the selection again",async()=>{
  const x=fixture(),child={id:`folder_${"c".repeat(32)}`,parentId:folder.id,name:"Reports"};
  x.tx.buildProjectFileFolder.findFirst.mockResolvedValueOnce(folder).mockResolvedValueOnce(folder).mockResolvedValueOnce(child);
  const cmd=parseExplicitProjectFileCommand('Trash selection file "Documents/inventory.csv", folder "Documents/Reports"')!;
  const first=await commitDurableProjectFileCommand(x.client,execution,rootId,cmd,x.check);
  expect(first).toContain("1 files and 1 folders");
  expect(x.transaction).toHaveBeenCalledWith(expect.any(Function),{isolationLevel:"Serializable",timeout:15000});
  expect(f.organize).toHaveBeenCalledExactlyOnceWith(x.db,scope,{action:"trashSelection",folders:[child],assets:[{assetId:asset.id,expected:{folderId:folder.id,displayName:null}}]},{execution});
  expect(await commitDurableProjectFileCommand(x.client,execution,rootId,cmd,x.check)).toBe(first);
  expect(f.organize).toHaveBeenCalledOnce();expect(x.tx.buildMediaAsset.findMany).toHaveBeenCalledOnce();
 });
 it("resolves every batch target before handing off to the canonical service",async()=>{
  const x=fixture();x.tx.buildMediaAsset.findMany.mockResolvedValueOnce([asset]).mockResolvedValueOnce([]);
  await expect(applyExplicitProjectFileCommand(x.db,scope,parseExplicitProjectFileCommand('Trash selection file "Documents/inventory.csv", file "Documents/missing.csv"')!)).rejects.toMatchObject({status:404});
  expect(f.organize).not.toHaveBeenCalled();
 });
 it("restores a mixed trash selection through one canonical command and replays its durable receipt",async()=>{
  const x=fixture(),date=new Date("2026-12-14T00:00:00.000Z"),child={id:`folder_${"c".repeat(32)}`,parentId:folder.id,name:"Reports"};
  const retainedChild={...child,trashRootId:child.id,trashedAt:date};
  x.tx.buildProjectFileFolder.findFirst.mockResolvedValueOnce(folder).mockResolvedValueOnce(folder).mockResolvedValueOnce(retainedChild);
  x.tx.buildMediaAsset.findMany.mockResolvedValueOnce([{...asset,trashedAt:date}]);
  const cmd=parseExplicitProjectFileCommand('Restore selection file "Documents/inventory.csv", folder "Documents/Reports"')!;
  expect(cmd.action).toBe("restoreSelection");
  const first=await commitDurableProjectFileCommand(x.client,execution,rootId,cmd,x.check);
  expect(first).toContain("Restored 2 selected items");
  expect(f.organize).toHaveBeenCalledExactlyOnceWith(x.db,scope,{action:"restoreSelection",items:[{action:"restoreFolder",expected:child,trashedAt:date.toISOString()},{action:"restoreAsset",assetId:asset.id,expected:{folderId:folder.id,displayName:null},trashedAt:date.toISOString()}]},{execution});
  expect(x.transaction).toHaveBeenCalledWith(expect.any(Function),{isolationLevel:"Serializable",timeout:15000});
  expect(await commitDurableProjectFileCommand(x.client,execution,rootId,cmd,x.check)).toBe(first);
  expect(f.organize).toHaveBeenCalledOnce();expect(x.tx.buildMediaAsset.findMany).toHaveBeenCalledOnce();
 });
 it("rejects ambiguous, missing or duplicate resolved restore selections before mutation",async()=>{
  const x=fixture(),date=new Date("2026-12-14T00:00:00.000Z"),retained={...asset,trashedAt:date};
  expect(parseExplicitProjectFileCommand('Restore selection all files')).toBeNull();
  expect(parseExplicitProjectFileCommand('Restore selection file "inventory.csv", file "inventory.csv"')).toBeNull();
  x.tx.buildMediaAsset.findMany.mockResolvedValueOnce([retained]).mockResolvedValueOnce([retained]);
  await expect(applyExplicitProjectFileCommand(x.db,scope,parseExplicitProjectFileCommand('Restore selection file "inventory.csv", file "Documents/inventory.csv"')!)).rejects.toMatchObject({status:400});
  x.tx.buildMediaAsset.findMany.mockResolvedValueOnce([retained]).mockResolvedValueOnce([]);
  await expect(applyExplicitProjectFileCommand(x.db,scope,parseExplicitProjectFileCommand('Restore selection file "inventory.csv", file "missing.csv"')!)).rejects.toMatchObject({status:404});
  expect(f.organize).not.toHaveBeenCalled();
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
