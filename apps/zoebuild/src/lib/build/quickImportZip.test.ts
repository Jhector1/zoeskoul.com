import JSZip from "jszip";
import { ZOEBUILD_PROJECT_LIMITS } from "@zoeskoul/build-executor-contracts";
import {createHash} from "node:crypto";
import {pathOf} from "@zoeskoul/learner-workspace/ide/fsTree";
import {describe,expect,it} from "vitest";
import {parseQuickImportZip,readBoundedImportBody} from "./quickImportZip";

async function fixture(extra:Record<string,string|Buffer>={},prefix="app/"){
  const zip=new JSZip();
  const files={
    "package.json":JSON.stringify({name:"customer-app",packageManager:"pnpm@10.33.0",dependencies:{"@tanstack/react-start":"1.169.4","@tanstack/react-router":"1.170.46"}}),
    "src/router.tsx":"export const router = {};",
    "src/routes/__root.tsx":"export const Route = {};",
    "src/routes/index.tsx":"export const Home = () => null;",
    "vite.config.ts":"export default {};",
    ...extra,
  };
  for(const [path,source] of Object.entries(files))zip.file(prefix+path,source);
  return zip.generateAsync({type:"nodebuffer"});
}
describe("quick ZIP import",()=>{
  it("imports one wrapped project without credentials, generated router, dependencies or old seals",async()=>{
    const imported=await parseQuickImportZip(await fixture({
      ".env":"SECRET=private",
      "node_modules/foo/index.js":"ignored",
      "pnpm-lock.yaml":"old",
      "zoebuild-dependency-approval.json":"old approval",
      "src/routeTree.gen.ts":"generated",
    }));
    expect(imported.title).toBe("customer-app");
    expect(imported.workspace.nodes.filter(n=>n.kind==="file").map(n=>n.name).sort()).toEqual(["__root.tsx","index.tsx","package.json","router.tsx","vite.config.ts"]);
  });
  it("rejects traversal, invalid images and non-pinned dependencies",async()=>{
    await expect(parseQuickImportZip(await fixture({"../escape.ts":"bad"}))).rejects.toThrow(/unsafe path/);
    await expect(parseQuickImportZip(await fixture({"public/photo.png":"not a real image"}))).rejects.toThrow(/Invalid image/);
    await expect(parseQuickImportZip(await fixture({"package.json":JSON.stringify({packageManager:"pnpm@10.33.0",dependencies:{"@tanstack/react-start":"^1.0.0","@tanstack/react-router":"1.0.0"}})}))).rejects.toThrow(/exact pinned/);
  });
  it("preserves raster bytes, MIME, checksums and original paths",async()=>{
    // The parser checks signatures; full image decoding is tested separately.
    const png=Buffer.alloc(24);png.set([137,80,78,71,13,10,26,10]);
    const jpeg=Buffer.from([255,216,255,217]);
    const webp=Buffer.alloc(16);webp.write("RIFF",0);webp.write("WEBP",8);
    const assets={"public/images/logo.png":png,"src/assets/photo.jpg":jpeg,"public/hero.webp":webp};
    const {workspace}=await parseQuickImportZip(await fixture({...assets,"public/icon.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\"/>"}));
    for(const [path,bytes] of Object.entries(assets)){
      const node=workspace.nodes.find(n=>pathOf(workspace.nodes,n.id)===path);
      expect(node?.kind).toBe("file");
      if(node?.kind!=="file")throw Error("missing file");
      expect(node.content).toBe("");
      expect(node.binary?.data).toBe(bytes.toString("base64"));
      expect(node.binary?.checksum).toBe("sha256:"+createHash("sha256").update(bytes).digest("hex"));
      expect(node.binary?.sizeBytes).toBe(bytes.length);
    }
    const svg=workspace.nodes.find(n=>n.kind==="file"&&n.name==="icon.svg");
    expect(svg?.kind==="file"&&svg.binary).toBeUndefined();
  });
  it("rejects unsupported binaries and oversized raster files",async()=>{
    await expect(parseQuickImportZip(await fixture({"public/a.gif":Buffer.from("GIF89a")}))).rejects.toThrow(/Invalid image/);
    await expect(parseQuickImportZip(await fixture({"public/a.zip":Buffer.from("not a website asset")}))).rejects.toThrow(/Unsupported file/);
    await expect(parseQuickImportZip(await fixture({"public/huge.png":Buffer.alloc(ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes+1)}))).rejects.toThrow(/size limit/);
  },60_000);
  it("rejects high-ratio ZIP expansion from central-directory metadata",async()=>{
    const zip=new JSZip();
    zip.file("package.json",JSON.stringify({name:"customer-app",packageManager:"pnpm@10.33.0",dependencies:{"@tanstack/react-start":"1.169.4","@tanstack/react-router":"1.170.46"}}));
    zip.file("src/router.tsx","export const router = {};");
    zip.file("src/routes/__root.tsx","export const Route = {};");
    zip.file("src/routes/index.tsx","export const Home = () => null;");
    zip.file("vite.config.ts","export default {};");
    zip.file("src/ratio.txt","x".repeat(2*1024*1024),{compression:"DEFLATE"});
    const bytes=await zip.generateAsync({type:"nodebuffer",compression:"DEFLATE"});
    await expect(parseQuickImportZip(bytes)).rejects.toThrow(/expansion/);
  });
  it("rejects excess managed media",async()=>{
    const png=Buffer.alloc(24);png.set([137,80,78,71,13,10,26,10]);
    // Invalid first image proves the file-count preflight runs before decoding any payload.
    const extra:Record<string,Buffer>={"public/0.png":Buffer.from("not a PNG")};
    for(let i=1;i<=ZOEBUILD_PROJECT_LIMITS.maxManagedBinaryFiles;i++)extra[`public/${i}.png`]=png;
    await expect(parseQuickImportZip(await fixture(extra))).rejects.toThrow(/too many media files/);
  },60_000);
  it("caps decompressed file and streaming body sizes",async()=>{
    await expect(parseQuickImportZip(await fixture({"src/large.ts":"x".repeat(ZOEBUILD_PROJECT_LIMITS.maxTextFileBytes+1)}))).rejects.toThrow(/size limit/);
    await expect(readBoundedImportBody(new Request("https://example.com",{method:"POST",body:"1234"}),3)).rejects.toThrow(/size limit/);
  });
});
