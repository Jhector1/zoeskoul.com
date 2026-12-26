import {describe,expect,it,vi} from "vitest";
import {listProjectFolders,changeProjectFileOrganization} from "./projectFileOrganizationClient";
import {readPrivateProjectMediaPage,privateMediaPath} from "./projectMediaClient";
const project="project_test",id="asset_1234567890",folderId=`folder_${"a".repeat(32)}`;
const folder={id:folderId,parentId:"",name:"Documents"};
const organization={folderId,displayName:"New.csv"};
const item={id,kind:"file",origin:"uploaded",mimeType:"text/csv",originalFileName:"Old.csv",byteLength:12,width:null,height:null,altText:null,previewPath:privateMediaPath(project,id),organization};
describe("private organization transport",()=>{
 it("preserves optional metadata without changing existing unorganized receipts",()=>{
  expect(readPrivateProjectMediaPage({ok:true,items:[item],nextCursor:null},project).items).toEqual([item]);
  expect(()=>readPrivateProjectMediaPage({ok:true,items:[{...item,organization:{...organization,displayName:"bad.html"}}],nextCursor:null},project)).toThrow();
 });
 it("validates folder scope and cursor from untrusted responses",async()=>{
  const send=vi.fn(async()=>Response.json({ok:true,folders:[folder],nextCursor:null}));
  expect(await listProjectFolders(project,"",null,undefined,send)).toEqual({folders:[folder],nextCursor:null});
  expect(send).toHaveBeenCalledWith(`${privateMediaPath(project)}/organization?parent=`,expect.objectContaining({credentials:"same-origin"}));
  await expect(listProjectFolders(project,"",null,undefined,async()=>Response.json({ok:true,folders:[{...folder,parentId:folderId}],nextCursor:null}))).rejects.toThrow();
 });
 it("rejects mismatched mutation receipts",async()=>{
  const command={action:"organizeAsset",assetId:id,expected:{folderId:null,displayName:null},next:organization} as const;
  await expect(changeProjectFileOrganization(project,command,undefined,async()=>Response.json({ok:true,action:command.action,assetId:id,organization}))).resolves.toBeUndefined();
  await expect(changeProjectFileOrganization(project,command,undefined,async()=>Response.json({ok:true,action:command.action,assetId:"another_asset",organization}))).rejects.toThrow();
 });
});

it("validates folder rename, delete, trash and restore receipts",async()=>{
 const timestamp="2026-12-14T00:00:00.000Z";
 const rename={action:"renameFolder",expected:folder,name:"Reports"} as const;
 await expect(changeProjectFileOrganization(project,rename,undefined,async()=>Response.json({ok:true,action:rename.action,folder:{...folder,name:"Reports"}}))).resolves.toBeUndefined();
 await expect(changeProjectFileOrganization(project,rename,undefined,async()=>Response.json({ok:true,action:rename.action,folder:{...folder,id:`folder_${"b".repeat(32)}`,name:"Reports"}}))).rejects.toThrow();
 const remove={action:"deleteEmptyFolder",expected:folder} as const;
 await expect(changeProjectFileOrganization(project,remove,undefined,async()=>Response.json({ok:true,action:remove.action,folderId}))).resolves.toBeUndefined();
 const trash={action:"trashAsset",assetId:id,expected:organization} as const;
 await expect(changeProjectFileOrganization(project,trash,undefined,async()=>Response.json({ok:true,action:trash.action,assetId:id,trashedAt:timestamp}))).resolves.toBeUndefined();
 await expect(changeProjectFileOrganization(project,trash,undefined,async()=>Response.json({ok:true,action:trash.action,assetId:id,trashedAt:"invalid"}))).rejects.toThrow();
 const restore={action:"restoreAsset",assetId:id,expected:organization,trashedAt:timestamp} as const;
 await expect(changeProjectFileOrganization(project,restore,undefined,async()=>Response.json({ok:true,action:restore.action,assetId:id,trashedAt:null}))).resolves.toBeUndefined();
 expect(readPrivateProjectMediaPage({ok:true,items:[{...item,trashedAt:timestamp}],nextCursor:null},project).items[0]?.trashedAt).toBe(timestamp);
 expect(()=>readPrivateProjectMediaPage({ok:true,items:[{...item,trashedAt:"bad"}],nextCursor:null},project)).toThrow();
});

it("requires exact library replacement receipt and original folder",async()=>{
 const command={action:"replaceLibraryImage",sourceAssetId:id,replacementAssetId:"asset_abcdefghij",sourceExpected:{folderId,displayName:"Old.jpg"},replacementExpected:{folderId,displayName:"New.png"}} as const;
 const receipt={ok:true,action:command.action,sourceAssetId:id,replacementAssetId:command.replacementAssetId,organization:{folderId,displayName:"Old.png"},trashedAt:"2026-12-17T00:00:00.000Z"};
 await expect(changeProjectFileOrganization(project,command,undefined,async()=>Response.json(receipt))).resolves.toBeUndefined();
 await expect(changeProjectFileOrganization(project,command,undefined,async()=>Response.json({...receipt,replacementAssetId:"other_asset"}))).rejects.toThrow();
 await expect(changeProjectFileOrganization(project,command,undefined,async()=>Response.json({...receipt,organization:{folderId:null,displayName:"Old.png"}}))).rejects.toThrow();
});


it("validates all restored IDs in the atomic selection receipt",async()=>{
 const stamp="2026-12-14T00:00:00.000Z";
 const command={action:"restoreSelection",items:[{action:"restoreAsset",assetId:id,expected:organization,trashedAt:stamp},{action:"restoreFolder",expected:folder,trashedAt:stamp}]} as const;
 const receipt={ok:true,action:command.action,folderIds:[folderId],assetIds:[id],trashedAt:null};
 const send=vi.fn(async()=>Response.json(receipt));
 await expect(changeProjectFileOrganization(project,command,undefined,send)).resolves.toBeUndefined();
 expect(send).toHaveBeenCalledOnce();
 for(const bad of [{...receipt,assetIds:[]},{...receipt,folderIds:[]},{...receipt,trashedAt:stamp}])await expect(changeProjectFileOrganization(project,command,undefined,async()=>Response.json(bad))).rejects.toThrow();
});

it("retries an interrupted mutation with the same operation identity and returns the committed head",async()=>{
 const command={action:"trashAsset",assetId:id,expected:organization} as const;
 const keys:string[]=[];
 const version=await changeProjectFileOrganization(project,command,undefined,async(_,init)=>{
  keys.push(new Headers(init?.headers).get("Idempotency-Key")!);
  if(keys.length===1)throw Error("response lost");
  return Response.json({ok:true,action:command.action,assetId:id,trashedAt:"2026-12-14T00:00:00.000Z",sourceVersion:4});
 });
 expect(keys[0]).toMatch(/^[a-f0-9-]{36}$/);
 expect(keys).toEqual([keys[0],keys[0]]);
 expect(version).toBe(4);
});
