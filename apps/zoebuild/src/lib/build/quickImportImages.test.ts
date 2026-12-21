import {describe,it,expect,vi} from "vitest";
import {createHash,randomUUID} from "node:crypto";
import sharp from "sharp";
import type {PrismaClient} from "@zoeskoul/db";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import type {ManagedBinaryAtomicCommit} from "./managedBinaryCommit";
import type {PrivateStagingUpload} from "./managedBinaryStaging";
vi.mock("server-only",()=>({}));
const mocks=vi.hoisted(()=>({read:vi.fn(),commit:vi.fn(),upload:vi.fn<PrivateStagingUpload>(),journal:vi.fn(),authorize:vi.fn(),store:vi.fn()}));
vi.mock("./cloudflareR2MediaServer",()=>({createZoeBuildPrivateR2ObjectStore:mocks.store}));
vi.mock("./managedBinaryUploadJournal",()=>({createDurableManagedBinaryUploader:()=>({upload:mocks.upload,journal:mocks.journal})}));
vi.mock("./prismaManagedBinaryPort",()=>({createPrismaManagedBinaryPort:()=>({readOwnedRevision:mocks.read,commitOwnedRevision:mocks.commit})}));
vi.mock("./quickSupport",()=>({assertQuickSupportActor:mocks.authorize}));
import {quickImportTextBase,syncQuickImportImages,validateQuickImportImages} from "./quickImportImages";

const scope={ownerId:"customer123",buildProjectId:"project123"};
const client={} as PrismaClient;
async function workspace():Promise<WorkspaceStateV2>{
  const nodes:WorkspaceStateV2["nodes"]=[
    {id:"index",kind:"file",name:"index.tsx",parentId:null,content:"export default function Home(){return null;}",createdAt:1,updatedAt:1},
    {id:"public",kind:"folder",name:"public",parentId:null,createdAt:1,updatedAt:1}
  ];
  for(const format of ["png","jpeg","webp"] as const){
    const bytes=await sharp({create:{width:8,height:6,channels:3,background:"#234567"}}).toFormat(format).toBuffer();
    nodes.push({id:format==="png"?"image_png":format,kind:"file",name:"hero."+format,parentId:"public",createdAt:1,updatedAt:1,content:"",
      binary:{encoding:"base64",data:bytes.toString("base64"),mimeType:"image/"+format,sizeBytes:bytes.length,checksum:"sha256:"+createHash("sha256").update(bytes).digest("hex")}});
  }
  return {version:2,language:"web",nodes,openTabs:["index"],activeFileId:"index",entryFileId:"index",stdin:"",expanded:[],leftPct:26};
}
describe("quick ZIP managed images",()=>{
  it("fully decodes images, stages customer-scoped objects and commits a stripped bound revision",async()=>{
    vi.clearAllMocks();
    const source=await workspace();
    expect(await validateQuickImportImages(source)).toBe(3);
    const base=quickImportTextBase(source);
    expect(base.nodes).toHaveLength(2);
    mocks.read.mockResolvedValue({kind:"legacy",workspace:base});
    mocks.upload.mockImplementation(async ({bytes,mimeType})=>{
      const sha256=createHash("sha256").update(bytes).digest("hex");
      const assetId="asset_"+randomUUID().replaceAll("-","");
      return {...scope,assetId,objectKey:`project-media/${scope.ownerId}/${scope.buildProjectId}/${assetId}/${sha256}`,sha256,mimeType,byteLength:bytes.length};
    });
    mocks.commit.mockResolvedValue({kind:"committed",sourceVersion:2});
    const result=await syncQuickImportImages({client,...scope,workspace:source});
    expect(result).toEqual({sourceVersion:2,stagedAssets:3});
    expect(mocks.upload).toHaveBeenCalledTimes(3);
    expect(mocks.journal).toHaveBeenCalledTimes(3);
    const committed=mocks.commit.mock.calls[0]?.[0] as ManagedBinaryAtomicCommit<WorkspaceStateV2>;
    expect(committed.scope).toEqual(scope);
    expect(committed.revision.bindings.map(b=>b.path).sort()).toEqual(["public/hero.jpeg","public/hero.png","public/hero.webp"]);
    expect(committed.snapshot.workspace.nodes.some(n=>n.kind==="file"&&n.binary)).toBe(false);
  });
  it("rejects corrupt raster data before making any uploads",async()=>{
    vi.clearAllMocks();
    const source=await workspace();
    const file=source.nodes.find(n=>n.id==="jpeg");
    if(file?.kind!=="file"||!file.binary)throw Error("missing fixture");
    file.binary={...file.binary,data:Buffer.from([255,216,255,0]).toString("base64"),sizeBytes:4};
    await expect(validateQuickImportImages(source)).rejects.toThrow(/Invalid or unsupported media/);
    expect(mocks.upload).not.toHaveBeenCalled();
  });
});
