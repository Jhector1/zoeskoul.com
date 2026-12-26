import {describe,expect,it,vi} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";
import {getBuildProjectCommand} from "@zoeskoul/build-application";
import {createPrismaBuildProjectReader,readOwnedEditorProject} from "./readBuildProjects";

const reads=vi.hoisted(()=>({canonical:vi.fn(),initial:vi.fn(),editor:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("./prismaManagedBinaryRead",()=>({readCanonicalOwnedBuildWorkspace:reads.canonical,readOwnedUncommittedBuildWorkspace:reads.initial,readOwnedEditorReferenceWorkspace:reads.editor}));
const initialKey="zb:initial:v1:10372f53-65e6-4ba8-883d-000000000001";
const access={userId:"owner-1",entitlements:[]};
function fixture(version=5,exists=true,key:string|null=initialKey){
  const row={id:"project-1",stackId:"tanstack-start-v1",status:"draft",specification:null,
    codeProject:{id:"code-1",title:"Site",description:null,language:"web",currentVersion:version,updatedAt:new Date(1000),entryPath:"src/index.tsx",activePath:"src/index.tsx",workspace:{private:"inline bytes"}}};
  const findProject=vi.fn(async (_query:unknown)=>exists?row:null);
  const findCode=vi.fn(async (_query:unknown)=>key?{creationRequestKey:key}:null);
  const client={buildProject:{findFirst:findProject},codeProject:{findFirst:findCode}} as unknown as PrismaClient;
  return {client,findProject,findCode,row};
}

describe("typed owner-scoped metadata-only project reads",()=>{
  it("does not select workspace or contact the hydration adapter for polling",async()=>{
    reads.canonical.mockClear();reads.initial.mockClear();
    const {client,findProject,findCode}=fixture();
    const reader=createPrismaBuildProjectReader(client,{allowUncommitted:true,metadataOnly:true});
    const result=await getBuildProjectCommand({access,buildProjectId:"project-1",reader});
    expect(result?.sourceVersion).toBe(5);expect(result).not.toHaveProperty("workspace");
    expect(findProject).toHaveBeenCalledWith(expect.objectContaining({where:{id:"project-1",codeProject:{ownerId:"owner-1",archivedAt:null}},select:expect.objectContaining({codeProject:{select:expect.objectContaining({workspace:false})}})}));
    expect(findCode).not.toHaveBeenCalled();expect(reads.canonical).not.toHaveBeenCalled();expect(reads.initial).not.toHaveBeenCalled();
  });
  it("preserves the full-byte loader for execution and editor consumers",async()=>{
    const {client,findProject}=fixture();reads.canonical.mockClear();reads.canonical.mockResolvedValue({nodes:[]});
    const result=await createPrismaBuildProjectReader(client).getOwnedBuildProject("owner-1","project-1");
    expect(result?.workspace).toEqual({nodes:[]});expect(reads.canonical).toHaveBeenCalledTimes(1);
    expect(findProject).toHaveBeenCalledWith(expect.objectContaining({select:expect.objectContaining({codeProject:{select:expect.objectContaining({workspace:true})}})}));
  });
  it("fails closed for an unauthenticated, missing or foreign project",async()=>{
    const {client,findProject}=fixture(5,false);reads.canonical.mockClear();
    const reader=createPrismaBuildProjectReader(client,{metadataOnly:true});
    await expect(getBuildProjectCommand({access:{userId:null,entitlements:[]},buildProjectId:"project-1",reader})).rejects.toThrow();
    expect(findProject).not.toHaveBeenCalled();
    expect(await getBuildProjectCommand({access,buildProjectId:"project-1",reader})).toBeNull();
    expect(reads.canonical).not.toHaveBeenCalled();
  });
  it("requires the existing private version-zero identity without selecting draft bytes",async()=>{
    const {client,findCode}=fixture(0);reads.initial.mockClear();reads.canonical.mockClear();
    expect(await createPrismaBuildProjectReader(client,{metadataOnly:true}).getOwnedBuildProject("owner-1","project-1")).toBeNull();
    expect(findCode).not.toHaveBeenCalled();
    const result=await createPrismaBuildProjectReader(client,{metadataOnly:true,allowUncommitted:true}).getOwnedBuildProject("owner-1","project-1");
    expect(result?.sourceVersion).toBe(0);expect(result).not.toHaveProperty("workspace");
    expect(findCode).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({ownerId:"owner-1",id:"code-1",currentVersion:0,visibility:"private",shareToken:null,revisions:{none:{}}}),select:{creationRequestKey:true}}));
    expect(reads.initial).not.toHaveBeenCalled();expect(reads.canonical).not.toHaveBeenCalled();
    for(const key of [null,"wrong-key"]){
      const {client:invalid}=fixture(0,true,key);
      expect(await createPrismaBuildProjectReader(invalid,{metadataOnly:true,allowUncommitted:true}).getOwnedBuildProject("owner-1","project-1")).toBeNull();
    }
  });
});

it("only uses hydrated editor fallback by explicit rollback or stack ineligibility",async()=>{
 const {client,row}=fixture();
 reads.canonical.mockClear();
 try{
   vi.stubEnv("ZOEBUILD_EDITOR_REFERENCE_MODE",undefined);
   reads.editor.mockRejectedValueOnce(Error("MANAGED_DB_MARKED_MANIFEST_MISSING"));
   await expect(readOwnedEditorProject(client,access,row.id)).rejects.toThrow("MANAGED_DB_MARKED_MANIFEST_MISSING");
   expect(reads.canonical).not.toHaveBeenCalled();
   vi.stubEnv("ZOEBUILD_EDITOR_REFERENCE_MODE","0");
   expect((await readOwnedEditorProject(client,access,row.id))?.referenceMode).toBe(false);
   vi.stubEnv("ZOEBUILD_EDITOR_REFERENCE_MODE","1");
   row.stackId="react-vite-v1";
   expect((await readOwnedEditorProject(client,access,row.id))?.referenceMode).toBe(false);
   expect(reads.canonical).toHaveBeenCalledTimes(2);
   expect(reads.editor).toHaveBeenCalledTimes(1);
 }finally{vi.unstubAllEnvs();}
});
