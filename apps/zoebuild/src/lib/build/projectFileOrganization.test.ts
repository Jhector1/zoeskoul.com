import {beforeEach,describe,expect,it,vi} from "vitest";
const f=vi.hoisted(()=>{
 const tx={buildProject:{findFirst:vi.fn()},codeProjectRevision:{findUnique:vi.fn()},buildManagedBinaryRevision:{findUnique:vi.fn()},buildManagedBinaryUploadIntent:{findMany:vi.fn().mockResolvedValue([])},buildManagedBinaryVariantPin:{findMany:vi.fn()},buildProjectFileFolder:{findFirst:vi.fn(),findMany:vi.fn(),createMany:vi.fn(),updateMany:vi.fn(),deleteMany:vi.fn()},buildMediaAsset:{findFirst:vi.fn(),findMany:vi.fn(),updateMany:vi.fn()}};
 return {tx,prisma:{...tx,$transaction:vi.fn()}};
});
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:f.prisma}));
import {organizeOwnedProjectFile,listOwnedProjectFolders,readOwnedFileOrganization} from "./projectFileOrganization";
import * as sourceReader from "./readManagedBinaryRevisionInTransaction";
import {PROJECT_FILE_ORGANIZATION_SELECTION_LIMIT,isProjectAssetNameForMime,parseFileOrganizationCommand,projectAssetDefaultName} from "./projectFileOrganizationContract";
import {privateMediaBytesResponse} from "./privateMediaTransport";
const scope={ownerId:"owner_test",buildProjectId:"project_test"},assetId="asset_1234567890",folderId=`folder_${"a".repeat(32)}`,otherFolder=`folder_${"b".repeat(32)}`;
const folder={id:folderId,parentId:"",name:"Documents"};
const expected={folderId:null,displayName:null};
const next={folderId,displayName:"New name.csv"};
const command={action:"organizeAsset",assetId,expected,next} as const;
const ready={...scope,id:assetId,visibility:"private",state:"ready",kind:{in:["image","video","file"]},trashedAt:null};
beforeEach(()=>{
 vi.resetAllMocks();f.prisma.$transaction.mockImplementation(async fn=>fn(f.tx));
 f.tx.buildProject.findFirst.mockResolvedValue({id:scope.buildProjectId,codeProject:{id:"code_project",currentVersion:0,workspace:{nodes:[]}}});
 f.tx.buildProjectFileFolder.findFirst.mockResolvedValue(folder);
 f.tx.buildProjectFileFolder.createMany.mockResolvedValue({count:1});
 f.tx.buildProjectFileFolder.updateMany.mockResolvedValue({count:1});
 f.tx.buildProjectFileFolder.deleteMany.mockResolvedValue({count:1});
 f.tx.buildMediaAsset.findFirst.mockResolvedValue({id:assetId,mimeType:"text/csv",...expected});
 f.tx.buildMediaAsset.updateMany.mockResolvedValue({count:1});
 f.tx.buildMediaAsset.findMany.mockResolvedValue([]);
});
describe("canonical file organization",()=>{
 it("rejects unsafe names, scope injection and extension substitutions",()=>{
  for(const name of ["../a.csv","a/b.csv","a\n.csv","a\u202e.csv","a.html","a.csv ",".csv"])expect(isProjectAssetNameForMime(name,"text/csv")).toBe(false);
  expect(isProjectAssetNameForMime("Nouveau fichier.CSV","text/csv")).toBe(true);
  expect(isProjectAssetNameForMime("logo.jpeg","image/jpeg")).toBe(true);
  expect(projectAssetDefaultName({id:assetId,mimeType:"video/mp4"})).toBe(`${assetId}.mp4`);
  expect(parseFileOrganizationCommand({...command,ownerId:"other"})).toBeNull();
  expect(parseFileOrganizationCommand({...command,next:{folderId:"../other",displayName:null}})).toBeNull();
 });
 it("creates a scoped folder without preparing application source or dispatching a compiler",async()=>{
  const verifier=await import("./zoeTanstackWorkerCandidate");
  const build=vi.spyOn(verifier,"verifyTanstackWorkerEditCandidate");
  const prepare=vi.spyOn(sourceReader,"readManagedBinaryRevisionInTransaction");
  try{
    await organizeOwnedProjectFile(scope,{action:"createFolder",parentId:"",name:folder.name});
    expect(prepare).not.toHaveBeenCalled();
    expect(build).not.toHaveBeenCalled();
  }finally{build.mockRestore();prepare.mockRestore();}
 });
 it("creates or reuses a scoped root folder by exact sibling name",async()=>{
  const action={action:"createFolder",parentId:"",name:folder.name};
  expect(await organizeOwnedProjectFile(scope,action)).toEqual({action:action.action,folder});
  expect(f.prisma.$transaction).toHaveBeenCalledWith(expect.any(Function),{isolationLevel:"Serializable"});
  expect(f.tx.buildProjectFileFolder.createMany).toHaveBeenCalledWith({data:[{...scope,parentId:"",name:folder.name,id:expect.stringMatching(/^folder_[a-f0-9]{32}$/)}],skipDuplicates:true});
  f.tx.buildProjectFileFolder.createMany.mockResolvedValue({count:0});
  expect(await organizeOwnedProjectFile(scope,action)).toEqual({action:action.action,folder});
 });
 it("allows nesting only under an owned parent",async()=>{
  f.tx.buildProjectFileFolder.findFirst.mockResolvedValueOnce(null);
  await expect(organizeOwnedProjectFile(scope,{action:"createFolder",parentId:otherFolder,name:"Child"})).rejects.toMatchObject({status:404});
  expect(f.tx.buildProjectFileFolder.findFirst).toHaveBeenCalledWith({where:{...scope,id:otherFolder,trashRootId:null},select:{id:true}});
  expect(f.tx.buildProjectFileFolder.createMany).not.toHaveBeenCalled();
 });
 it("checks active ownership before any metadata mutation",async()=>{
  f.tx.buildProject.findFirst.mockResolvedValue(null);
  await expect(organizeOwnedProjectFile(scope,command)).rejects.toThrow("BUILD_MEDIA_ACCESS_DENIED");
  expect(f.tx.buildMediaAsset.findFirst).not.toHaveBeenCalled();expect(f.tx.buildMediaAsset.updateMany).not.toHaveBeenCalled();
 });
 it("renames and moves through exact scope and compare-and-set, changing no content identity",async()=>{
  expect(await organizeOwnedProjectFile(scope,command)).toEqual({action:command.action,assetId,organization:next});
  expect(f.tx.buildMediaAsset.findFirst).toHaveBeenCalledWith({where:ready,select:{id:true,mimeType:true,folderId:true,displayName:true}});
  expect(f.tx.buildProjectFileFolder.findFirst).toHaveBeenCalledWith({where:{...scope,id:folderId,trashRootId:null},select:{id:true}});
  expect(f.tx.buildMediaAsset.updateMany).toHaveBeenCalledWith({where:{...ready,...expected},data:next});
 });
 it("rejects foreign files, foreign folders and MIME changes",async()=>{
  f.tx.buildMediaAsset.findFirst.mockResolvedValueOnce(null);
  await expect(organizeOwnedProjectFile(scope,command)).rejects.toMatchObject({status:404});
  f.tx.buildProjectFileFolder.findFirst.mockResolvedValueOnce(null);
  await expect(organizeOwnedProjectFile(scope,command)).rejects.toMatchObject({status:404});
  await expect(organizeOwnedProjectFile(scope,{...command,next:{...next,displayName:"new.pdf"}})).rejects.toMatchObject({status:400});
  expect(f.tx.buildMediaAsset.updateMany).not.toHaveBeenCalled();
 });
 it("rejects stale organization and update races but accepts exact-result replay",async()=>{
  f.tx.buildMediaAsset.findFirst.mockResolvedValueOnce({id:assetId,mimeType:"text/csv",folderId:null,displayName:"Different.csv"});
  await expect(organizeOwnedProjectFile(scope,command)).rejects.toMatchObject({status:409});
  f.tx.buildMediaAsset.updateMany.mockResolvedValueOnce({count:0});
  await expect(organizeOwnedProjectFile(scope,command)).rejects.toMatchObject({status:409});
  f.tx.buildMediaAsset.findFirst.mockResolvedValueOnce({id:assetId,mimeType:"text/csv",...next});
  expect(await organizeOwnedProjectFile(scope,command)).toEqual({action:command.action,assetId,organization:next});
  expect(f.tx.buildMediaAsset.updateMany).toHaveBeenCalledTimes(1);
 });
 it("paginates only direct scoped children and rejects a foreign cursor",async()=>{
  f.tx.buildProjectFileFolder.findMany.mockResolvedValue([folder]);
  expect(await listOwnedProjectFolders(scope,"",null)).toEqual({folders:[folder],nextCursor:null});
  expect(f.tx.buildProjectFileFolder.findMany).toHaveBeenCalledWith({where:{...scope,parentId:"",trashRootId:null},orderBy:{id:"asc"},take:41,select:{id:true,parentId:true,name:true}});
  f.tx.buildProjectFileFolder.findFirst.mockResolvedValueOnce(null);
  await expect(listOwnedProjectFolders(scope,"",otherFolder)).rejects.toMatchObject({status:404});
  expect(f.tx.buildProjectFileFolder.findMany).toHaveBeenCalledTimes(1);
 });
 it("returns only bounded scoped metadata for canonical list items",async()=>{
  f.tx.buildMediaAsset.findMany.mockResolvedValue([{id:assetId,...next}]);
  expect(await readOwnedFileOrganization(scope,[assetId])).toEqual([{id:assetId,...next}]);
  expect(f.tx.buildMediaAsset.findMany).toHaveBeenCalledWith({where:{...scope,visibility:"private",state:"ready",kind:{in:["image","video","file"]},id:{in:[assetId]}},select:{id:true,folderId:true,displayName:true,trashedAt:true}});
  await expect(readOwnedFileOrganization(scope,Array(41).fill(assetId))).rejects.toMatchObject({status:400});
 });
 it("downloads a renamed file as an attachment while retaining the verified bytes",async()=>{
  const bytes=new TextEncoder().encode("a,b\n1,2"),req=new Request("https://example.invalid/media?download=1");
  const data={bytes,mimeType:"text/csv",filenameStem:assetId,requestId:"test",originalFileName:"Old.csv",downloadName:"New name.csv"};
  const response=privateMediaBytesResponse(req,data);
  expect(response.headers.get("Content-Disposition")).toBe("attachment; filename*=UTF-8''New%20name.csv");
  expect(response.headers.get("Content-Type")).toBe("application/octet-stream");
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  expect(()=>privateMediaBytesResponse(req,{...data,downloadName:"unsafe.html"})).toThrow();
 });
});

describe("reversible project file lifecycle",()=>{
 it("renames the exact folder and refuses conflicting sibling names",async()=>{
  const cmd={action:"renameFolder",expected:folder,name:"Reports"};
  f.tx.buildProjectFileFolder.findFirst.mockResolvedValueOnce(folder).mockResolvedValueOnce(null);
  expect(await organizeOwnedProjectFile(scope,cmd)).toEqual({action:cmd.action,folder:{...folder,name:"Reports"}});
  expect(f.tx.buildProjectFileFolder.updateMany).toHaveBeenCalledWith({where:{...scope,...folder,trashRootId:null},data:{name:"Reports"}});
  f.tx.buildProjectFileFolder.findFirst.mockResolvedValueOnce(folder).mockResolvedValueOnce({id:otherFolder});
  await expect(organizeOwnedProjectFile(scope,cmd)).rejects.toMatchObject({status:409});
  expect(f.tx.buildProjectFileFolder.updateMany).toHaveBeenCalledTimes(1);
 });
 it("removes only a confirmed empty folder; refuses foreign, stale, pending or trashed children",async()=>{
  const cmd={action:"deleteEmptyFolder",expected:folder};
  f.tx.buildProjectFileFolder.findFirst.mockResolvedValueOnce(null);
  await expect(organizeOwnedProjectFile(scope,cmd)).rejects.toMatchObject({status:404});
  f.tx.buildProjectFileFolder.findFirst.mockResolvedValueOnce({...folder,name:"Other"});
  await expect(organizeOwnedProjectFile(scope,cmd)).rejects.toMatchObject({status:409});
  f.tx.buildProjectFileFolder.findFirst.mockResolvedValueOnce(folder).mockResolvedValueOnce({id:otherFolder});
  await expect(organizeOwnedProjectFile(scope,cmd)).rejects.toMatchObject({code:"BUILD_PROJECT_FOLDER_NOT_EMPTY"});
  f.tx.buildProjectFileFolder.findFirst.mockResolvedValueOnce(folder).mockResolvedValueOnce(null);
  f.tx.buildMediaAsset.findFirst.mockResolvedValueOnce({id:assetId});
  await expect(organizeOwnedProjectFile(scope,cmd)).rejects.toMatchObject({code:"BUILD_PROJECT_FOLDER_NOT_EMPTY"});
  expect(f.tx.buildMediaAsset.findFirst).toHaveBeenLastCalledWith({where:{...scope,folderId},select:{id:true}});
  expect(f.tx.buildProjectFileFolder.deleteMany).not.toHaveBeenCalled();
  f.tx.buildProjectFileFolder.findFirst.mockResolvedValueOnce(folder).mockResolvedValueOnce(null);
  f.tx.buildMediaAsset.findFirst.mockResolvedValueOnce(null);
  expect(await organizeOwnedProjectFile(scope,cmd)).toEqual({action:cmd.action,folderId});
  expect(f.tx.buildProjectFileFolder.deleteMany).toHaveBeenCalledWith({where:{...scope,...folder,trashRootId:null}});
 });
 it("trashes only metadata and restores using exact trash timestamp and original folder",async()=>{
  const row={id:assetId,mimeType:"text/csv",...next,trashedAt:null};
  f.tx.buildMediaAsset.findFirst.mockResolvedValueOnce(row);
  const result=await organizeOwnedProjectFile(scope,{action:"trashAsset",assetId,expected:next});
  expect(result.action).toBe("trashAsset");if(result.action!=="trashAsset")throw Error("bad receipt");
  const timestamp=result.trashedAt;if(typeof timestamp!=="string")throw Error("missing timestamp");
  expect(f.tx.buildMediaAsset.updateMany).toHaveBeenCalledWith({where:{...ready,...next},data:{trashedAt:new Date(timestamp)}});
  f.tx.buildMediaAsset.findFirst.mockResolvedValueOnce({...row,trashedAt:new Date(timestamp)}).mockResolvedValueOnce({...row,trashedAt:new Date(timestamp)}).mockResolvedValueOnce(null);
  await expect(organizeOwnedProjectFile(scope,{action:"restoreAsset",assetId,expected:next,trashedAt:"2020-01-01T00:00:00.000Z"})).rejects.toMatchObject({status:409});
  expect(await organizeOwnedProjectFile(scope,{action:"restoreAsset",assetId,expected:next,trashedAt:timestamp})).toEqual({action:"restoreAsset",assetId,trashedAt:null});
  expect(f.tx.buildMediaAsset.updateMany).toHaveBeenLastCalledWith({where:{...ready,...next,trashedAt:new Date(timestamp)},data:{trashedAt:null}});
 });
 it("rejects foreign assets, stale organization, and invalid restore tokens without a write",async()=>{
  const cmd={action:"trashAsset",assetId,expected:next};
  f.tx.buildMediaAsset.findFirst.mockResolvedValueOnce(null);
  await expect(organizeOwnedProjectFile(scope,cmd)).rejects.toMatchObject({status:404});
  await expect(organizeOwnedProjectFile(scope,cmd)).rejects.toMatchObject({status:409});
  await expect(organizeOwnedProjectFile(scope,{action:"restoreAsset",assetId,expected:next,trashedAt:"bad"})).rejects.toMatchObject({status:400});
  expect(f.tx.buildMediaAsset.updateMany).not.toHaveBeenCalled();
 });
});


describe("mixed selection move",()=>{
 const destination={id:otherFolder,parentId:"",name:"Archive"};
 const batch={action:"moveSelection",parentId:otherFolder,folders:[folder],assets:[{assetId,expected}]} as const;
 it("moves siblings in a single serializable transaction without rewriting descendants",async()=>{
  f.tx.buildProjectFileFolder.findFirst.mockResolvedValueOnce(destination).mockResolvedValueOnce(folder).mockResolvedValueOnce(null);
  await expect(organizeOwnedProjectFile(scope,batch)).resolves.toEqual({action:"moveSelection",parentId:otherFolder,folderIds:[folderId],assetIds:[assetId]});
  expect(f.tx.buildProjectFileFolder.updateMany).toHaveBeenCalledWith({where:{...scope,...folder,trashRootId:null},data:{parentId:otherFolder}});
  expect(f.tx.buildMediaAsset.updateMany).toHaveBeenCalledWith({where:{...ready,...expected},data:{folderId:otherFolder}});
 });
 it("rejects moving a folder into itself or its descendants before mutation",async()=>{
  f.tx.buildProjectFileFolder.findFirst.mockResolvedValueOnce({...destination,parentId:folderId});
  await expect(organizeOwnedProjectFile(scope,batch)).rejects.toMatchObject({status:409});
  expect(f.tx.buildProjectFileFolder.updateMany).not.toHaveBeenCalled();
 });
 it("rejects stale folders, foreign destinations and duplicate selections",async()=>{
  f.tx.buildProjectFileFolder.findFirst.mockResolvedValueOnce(null);
  await expect(organizeOwnedProjectFile(scope,batch)).rejects.toMatchObject({status:404});
  f.tx.buildProjectFileFolder.findFirst.mockResolvedValueOnce(destination).mockResolvedValueOnce({...folder,name:"Renamed"});
  await expect(organizeOwnedProjectFile(scope,batch)).rejects.toMatchObject({status:409});
  expect(parseFileOrganizationCommand({...batch,folders:[folder,folder]})).toBeNull();
  expect(f.tx.buildMediaAsset.updateMany).not.toHaveBeenCalled();
 });
});

it("moves folder and descendants to one reversible group without touching previously trashed files",async()=>{
 const child={id:otherFolder};
 f.tx.buildProjectFileFolder.findFirst.mockResolvedValueOnce(folder);
 f.tx.buildProjectFileFolder.findMany.mockResolvedValueOnce([child]).mockResolvedValueOnce([]);
 f.tx.buildMediaAsset.findFirst.mockResolvedValueOnce(null);
 f.tx.buildProjectFileFolder.updateMany.mockResolvedValue({count:1});
 f.tx.buildMediaAsset.updateMany.mockResolvedValue({count:1});
 const result=await organizeOwnedProjectFile(scope,{action:"trashSelection",folders:[folder],assets:[]});
 expect(result.action).toBe("trashSelection");if(result.action!=="trashSelection")throw Error("receipt");
 expect(f.tx.buildMediaAsset.updateMany).toHaveBeenCalledWith({where:{...scope,visibility:"private",state:"ready",kind:{in:["image","video","file"]},folderId:{in:[folder.id,otherFolder]},trashedAt:null},data:{trashedAt:new Date(result.trashedAt),folderTrashId:folder.id}});
 f.tx.buildProjectFileFolder.findFirst.mockResolvedValueOnce(folder);
 f.tx.buildMediaAsset.findFirst.mockResolvedValueOnce(null);
 const restored=await organizeOwnedProjectFile(scope,{action:"restoreFolder",expected:folder,trashedAt:result.trashedAt});
 expect(restored).toEqual({action:"restoreFolder",folderId:folder.id,trashedAt:null});
 expect(f.tx.buildMediaAsset.updateMany).toHaveBeenLastCalledWith({where:{...scope,visibility:"private",state:"ready",kind:{in:["image","video","file"]},folderTrashId:folder.id,trashedAt:new Date(result.trashedAt)},data:{folderTrashId:null,trashedAt:null}});
});


describe("library-only image replacement",()=>{
 const source={id:assetId,mimeType:"image/jpeg",folderId,displayName:"Logo.jpg"},replacement={id:"asset_abcdefghij",mimeType:"image/png",folderId,displayName:"New.png"};
 const replace={action:"replaceLibraryImage",sourceAssetId:source.id,replacementAssetId:replacement.id,sourceExpected:{folderId,displayName:source.displayName},replacementExpected:{folderId,displayName:replacement.displayName}} as const;
 const setup=()=>{f.tx.buildMediaAsset.findFirst.mockResolvedValueOnce(source).mockResolvedValueOnce(replacement).mockResolvedValueOnce(null);};
 it("swaps only active library metadata in one serializable transaction without source links",async()=>{
  setup();const result=await organizeOwnedProjectFile(scope,replace);
  expect(result).toMatchObject({action:replace.action,sourceAssetId:source.id,replacementAssetId:replacement.id,organization:{folderId,displayName:"Logo.png"},trashedAt:expect.any(String)});
  expect(f.prisma.$transaction).toHaveBeenCalledWith(expect.any(Function),{isolationLevel:"Serializable"});
  expect(f.tx.buildMediaAsset.updateMany).toHaveBeenNthCalledWith(1,{where:{...scope,visibility:"private",state:"ready",kind:"image",trashedAt:null,folderTrashId:null,id:replacement.id,folderId,displayName:"New.png"},data:{folderId,displayName:"Logo.png"}});
  expect(f.tx.buildMediaAsset.updateMany).toHaveBeenNthCalledWith(2,{where:{...scope,visibility:"private",state:"ready",kind:"image",trashedAt:null,folderTrashId:null,id:source.id,folderId,displayName:"Logo.jpg"},data:{trashedAt:expect.any(Date)}});
 });
 it("checks the current source head even for unlinked replacements",async()=>{
  setup();await expect(organizeOwnedProjectFile(scope,replace)).resolves.toMatchObject({action:replace.action});
  expect(f.tx.buildProject.findFirst).toHaveBeenCalledTimes(2);
  expect(f.tx.buildMediaAsset.updateMany).toHaveBeenCalledTimes(2);
 });
 it("rejects a stale library replacement when either original is source-linked",async()=>{
  const spy=vi.spyOn(sourceReader,"readManagedBinaryRevisionInTransaction");
  try{
   for(const linked of [source.id,replacement.id]){
    spy.mockResolvedValueOnce({kind:"managed",revision:{bindings:[{assetId:linked}]}} as unknown as Awaited<ReturnType<typeof sourceReader.readManagedBinaryRevisionInTransaction>>);
    f.tx.buildMediaAsset.findFirst.mockResolvedValueOnce(source).mockResolvedValueOnce(replacement);
    await expect(organizeOwnedProjectFile(scope,replace)).rejects.toMatchObject({status:409,code:"BUILD_PROJECT_FILE_SOURCE_LINKED"});
   }
   expect(f.tx.buildMediaAsset.updateMany).not.toHaveBeenCalled();
  }finally{spy.mockRestore();}
 });
 it("uses the same metadata swap for non-image files of the same format",async()=>{
  const old={...source,mimeType:"text/csv",displayName:null,originalFileName:"Stock.csv"},next={...replacement,mimeType:"text/csv",displayName:null,originalFileName:"New.csv"};
  const command={...replace,action:"replaceLibraryAsset",sourceExpected:{folderId,displayName:null},replacementExpected:{folderId,displayName:null}};
  f.tx.buildMediaAsset.findFirst.mockResolvedValueOnce(old).mockResolvedValueOnce(next).mockResolvedValueOnce(null);
  await expect(organizeOwnedProjectFile(scope,command)).resolves.toMatchObject({action:"replaceLibraryAsset",organization:{folderId,displayName:"Stock.csv"}});
  expect(f.tx.buildManagedBinaryRevision.findUnique).not.toHaveBeenCalled();
 });
 it("rejects same IDs, scope injection and cross-folder swaps",()=>{
  expect(parseFileOrganizationCommand({...replace,replacementAssetId:source.id})).toBeNull();
  expect(parseFileOrganizationCommand({...replace,ownerId:"other"})).toBeNull();
  expect(parseFileOrganizationCommand({...replace,replacementExpected:{folderId:otherFolder,displayName:"New.png"}})).toBeNull();
 });
 it("rejects missing, stale and duplicate active names before metadata writes",async()=>{
  f.tx.buildMediaAsset.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(replacement);
  await expect(organizeOwnedProjectFile(scope,replace)).rejects.toMatchObject({status:404});
  f.tx.buildMediaAsset.findFirst.mockResolvedValueOnce({...source,displayName:"Changed.jpg"}).mockResolvedValueOnce(replacement);
  await expect(organizeOwnedProjectFile(scope,replace)).rejects.toMatchObject({status:409});
  f.tx.buildMediaAsset.findFirst.mockResolvedValueOnce(source).mockResolvedValueOnce(replacement).mockResolvedValueOnce({id:"duplicate"});
  await expect(organizeOwnedProjectFile(scope,replace)).rejects.toMatchObject({status:409});
  expect(f.tx.buildMediaAsset.updateMany).not.toHaveBeenCalled();
 });
 it("rejects a raced source retirement, relying on the existing transaction rollback",async()=>{
  setup();f.tx.buildMediaAsset.updateMany.mockResolvedValueOnce({count:1}).mockResolvedValueOnce({count:0});
  await expect(organizeOwnedProjectFile(scope,replace)).rejects.toMatchObject({status:409});
 });
});


describe("atomic restore selection",()=>{
 const stamp="2026-12-14T00:00:00.000Z",date=new Date(stamp);
 const restoreFolder={action:"restoreFolder",expected:folder,trashedAt:stamp} as const;
 const restoreAsset={action:"restoreAsset",assetId,expected,trashedAt:stamp} as const;
 const batch={action:"restoreSelection",items:[restoreAsset,restoreFolder]} as const;
 it("validates the same single-item contracts, rejects duplicate ids and bounds the selection",()=>{
  expect(parseFileOrganizationCommand(batch)).toEqual({action:"restoreSelection",items:[restoreFolder,restoreAsset]});
  for(const items of [[],[restoreAsset,restoreAsset],[restoreFolder,restoreFolder],[batch],[{...restoreAsset,trashedAt:"bad"}],[{...restoreFolder,ownerId:"foreign"}],Array.from({length:PROJECT_FILE_ORGANIZATION_SELECTION_LIMIT+1},(_,i)=>({...restoreAsset,assetId:`asset_${String(i).padStart(12,"0")}`}))])expect(parseFileOrganizationCommand({action:"restoreSelection",items})).toBeNull();
 });
 it("reuses the exact folder and individual asset restoration guards within one transaction",async()=>{
  f.tx.buildProjectFileFolder.findFirst.mockResolvedValueOnce(folder);
  f.tx.buildMediaAsset.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({id:assetId,...expected,mimeType:"text/csv",trashedAt:date,folderTrashId:null}).mockResolvedValueOnce(null);
  expect(await organizeOwnedProjectFile(scope,batch)).toEqual({action:"restoreSelection",folderIds:[folder.id],assetIds:[assetId],trashedAt:null});
  expect(f.prisma.$transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function),{isolationLevel:"Serializable",timeout:15000});
  expect(f.tx.buildMediaAsset.updateMany).toHaveBeenNthCalledWith(1,{where:{...scope,visibility:"private",state:"ready",kind:{in:["image","video","file"]},folderTrashId:folder.id,trashedAt:date},data:{folderTrashId:null,trashedAt:null}});
  expect(f.tx.buildMediaAsset.updateMany).toHaveBeenNthCalledWith(2,{where:{...scope,visibility:"private",state:"ready",kind:{in:["image","video","file"]},id:assetId,...expected,trashedAt:date},data:{trashedAt:null}});
 });
 it("rejects a stale member without returning a successful batch receipt",async()=>{
  f.tx.buildProjectFileFolder.findFirst.mockResolvedValueOnce(folder);
  f.tx.buildMediaAsset.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({id:assetId,...expected,trashedAt:new Date("2026-12-15T00:00:00.000Z"),folderTrashId:null});
  await expect(organizeOwnedProjectFile(scope,batch)).rejects.toMatchObject({status:409});
  expect(f.prisma.$transaction).toHaveBeenCalledOnce();
  expect(f.tx.buildMediaAsset.updateMany).toHaveBeenCalledOnce();
 });
});
