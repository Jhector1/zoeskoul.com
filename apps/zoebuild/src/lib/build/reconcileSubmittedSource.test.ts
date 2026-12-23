import {describe,it,expect,vi} from "vitest";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {sameSubmittedSource,reconcileSubmittedSource} from "./reconcileSubmittedSource";
const workspace=(content="submitted",data="YWJj")=>({version:2,language:"html",entryFileId:"file_main",activeFileId:"file_main",nodes:[{id:"file_main",kind:"file",name:"index.html",parentId:null,content,createdAt:1,updatedAt:1},{id:"file_pdf",kind:"file",name:"doc.pdf",parentId:null,content:"",createdAt:1,updatedAt:1,binary:{encoding:"base64",mimeType:"application/pdf",sizeBytes:3,checksum:"sha256:"+"a".repeat(64),data}}]}) as unknown as WorkspaceStateV2;
const read=(sourceVersion:number,saved=workspace(),codeProjectId="code_123")=>vi.fn(async(_url:RequestInfo|URL,_init?:RequestInit)=>new Response(JSON.stringify({ok:true,project:{buildProjectId:"project_123",codeProjectId,title:"test",sourceVersion,workspace:saved}})));
const reconcile=(fetchImpl:typeof fetch)=>reconcileSubmittedSource({buildProjectId:"project_123",codeProjectId:"code_123",baseVersion:3,submitted:workspace(),fetchImpl});
describe("manual source acknowledgement recovery",()=>{
 it("confirms the exact committed workspace once with a read",async()=>{const fetchImpl=read(4);expect(await reconcile(fetchImpl)).toEqual({kind:"confirmed",sourceVersion:4});expect(fetchImpl).toHaveBeenCalledOnce();expect(fetchImpl.mock.calls[0]?.[1]?.method??"GET").toBe("GET");});
 it("does not adopt a different or later revision",async()=>{expect(await reconcile(read(4,workspace("other")))).toEqual({kind:"conflict",sourceVersion:4});expect(await reconcile(read(5))).toEqual({kind:"conflict",sourceVersion:5});await expect(reconcile(read(4,workspace(),"other_code"))).rejects.toThrow();});
 it("keeps edits when the save was not confirmed",async()=>{expect(await reconcile(read(3,workspace("old")))).toEqual({kind:"unconfirmed",sourceVersion:3});});
 it("compares binary bytes, node identities and entry; ignores view metadata",()=>{const a=workspace();expect(sameSubmittedSource(a,{...a,activeFileId:"file_pdf"})).toBe(true);expect(sameSubmittedSource(a,workspace("submitted","eHl6"))).toBe(false);expect(sameSubmittedSource(a,{...a,entryFileId:"file_pdf"})).toBe(false);expect(sameSubmittedSource(a,{...a,nodes:a.nodes.map(n=>({...n,id:"other_"+n.id}))})).toBe(false);});
});
