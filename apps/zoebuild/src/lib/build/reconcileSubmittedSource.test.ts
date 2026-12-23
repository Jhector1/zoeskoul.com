import {describe,it,expect,vi} from "vitest";
import {createHash} from "node:crypto";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {sameSubmittedSource,reconcileSubmittedSource,sameSubmittedReferenceSource} from "./reconcileSubmittedSource";
import {EDITOR_REFERENCE_WORKSPACE_FORMAT,type EditorReferenceWorkspace} from "./editorReferenceWorkspace";
const checksum=`sha256:${createHash("sha256").update("abc").digest("hex")}`;
const workspace=(content="submitted",data="YWJj"):WorkspaceStateV2=>({version:2,language:"web",entryFileId:"file_main",activeFileId:"file_main",openTabs:["file_main"],expanded:[],stdin:"",leftPct:30,nodes:[{id:"file_main",kind:"file",name:"index.html",parentId:null,content,createdAt:1,updatedAt:1},{id:"file_pdf",kind:"file",name:"doc.pdf",parentId:null,content:"",createdAt:1,updatedAt:1,binary:{encoding:"base64",mimeType:"application/pdf",sizeBytes:3,checksum,data}}]});
function projection(sourceVersion:number,saved=workspace(),managed=false):EditorReferenceWorkspace{
 const editor={format:EDITOR_REFERENCE_WORKSPACE_FORMAT,sourceVersion,workspace:saved,references:[]};
 if(!managed)return editor;
 return {...editor,workspace:{...saved,nodes:saved.nodes.map(n=>{if(n.kind!=="file"||!n.binary)return n;const {binary,...without}=n;return without;})},references:[{nodeId:"file_pdf",path:"doc.pdf",mimeType:"application/pdf",sizeBytes:3,checksum}]};
}
const read=(sourceVersion:number,saved=workspace(),codeProjectId="code_123",managed=false)=>vi.fn(async(_url:RequestInfo|URL,_init?:RequestInit)=>new Response(JSON.stringify({ok:true,project:{buildProjectId:"project_123",codeProjectId,title:"test",sourceVersion},editor:projection(sourceVersion,saved,managed)})));
const reconcile=(fetchImpl:typeof fetch)=>reconcileSubmittedSource({buildProjectId:"project_123",codeProjectId:"code_123",baseVersion:3,submitted:workspace(),fetchImpl});
describe("manual source acknowledgement recovery",()=>{
 it("confirms the exact committed legacy workspace once with a read",async()=>{const fetchImpl=read(4);expect(await reconcile(fetchImpl)).toEqual({kind:"confirmed",sourceVersion:4});expect(fetchImpl).toHaveBeenCalledOnce();expect(fetchImpl.mock.calls[0]?.[1]?.method??"GET").toBe("GET");expect(fetchImpl.mock.calls[0]?.[0]).toBe("/api/build/projects/project_123?editorReferences=1");});
 it("does not adopt a different or later revision",async()=>{expect(await reconcile(read(4,workspace("other")))).toEqual({kind:"conflict",sourceVersion:4});expect(await reconcile(read(5))).toEqual({kind:"conflict",sourceVersion:5});await expect(reconcile(read(4,workspace(),"other_code"))).rejects.toThrow();});
 it("keeps edits when the save was not confirmed",async()=>{expect(await reconcile(read(3,workspace("old")))).toEqual({kind:"unconfirmed",sourceVersion:3});});
 it("compares binary bytes, node identities and entry; ignores view metadata",()=>{const a=workspace();expect(sameSubmittedSource(a,{...a,activeFileId:"file_pdf"})).toBe(true);expect(sameSubmittedSource(a,workspace("submitted","eHl6"))).toBe(false);expect(sameSubmittedSource(a,{...a,entryFileId:"file_pdf"})).toBe(false);expect(sameSubmittedSource(a,{...a,nodes:a.nodes.map(n=>({...n,id:"other_"+n.id}))})).toBe(false);});
 it("confirms managed source using the immutable digest without retrieving the original",async()=>{const fetchImpl=read(4,workspace(),"code_123",true);expect(await reconcile(fetchImpl)).toEqual({kind:"confirmed",sourceVersion:4});expect(fetchImpl).toHaveBeenCalledOnce();});
 it("does not trust a forged submitted checksum or ambiguous reference list",async()=>{const editor=projection(4,workspace(),true);expect(await sameSubmittedReferenceSource(workspace("submitted","eHl6"),editor)).toBe(false);expect(await sameSubmittedReferenceSource(workspace(),{...editor,references:[]})).toBe(false);});
});
