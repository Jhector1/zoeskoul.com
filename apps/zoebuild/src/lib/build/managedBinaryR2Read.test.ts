import {describe,it,expect,vi} from "vitest";
const mock=vi.hoisted(()=>({original:vi.fn(async(_key:string)=>Uint8Array.of(1)),variant:vi.fn(async(_key:string)=>Uint8Array.of(2))}));
vi.mock("server-only",()=>({}));
vi.mock("./cloudflareR2MediaServer",()=>({createZoeBuildPrivateR2ObjectStore:()=>({read:mock.original}),createZoeBuildPrivateR2VariantStore:()=>({read:mock.variant})}));
import {readManagedBinaryR2Object} from "./managedBinaryR2Read";
describe("managed revision private namespace dispatch",()=>{
  it("selects original and derivative stores without uploading",async()=>{
    const original="project-media/owner/project/asset/sha",variant="project-media-variants/owner/project/asset/source/profile/sha";
    expect(await readManagedBinaryR2Object(original)).toEqual(Uint8Array.of(1));
    expect(await readManagedBinaryR2Object(variant)).toEqual(Uint8Array.of(2));
    expect(mock.original).toHaveBeenCalledWith(original);
    expect(mock.variant).toHaveBeenCalledWith(variant);
  });
  it("refuses unrelated object namespaces",async()=>{
    await expect(readManagedBinaryR2Object("project-thumbnails/owner/project/sha")).rejects.toThrow("MANAGED_BINARY_OBJECT_NAMESPACE_INVALID");
  });
});
