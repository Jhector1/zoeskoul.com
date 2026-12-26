import {PROJECT_DEPENDENCY_APPROVAL_PATH} from "@zoeskoul/build-preparation";
import {splitDetachedTanstackBuildRequest} from "@zoeskoul/build-executor-contracts";
import {resolveDetachedTanstackBuildSource} from "./tanstackDetachedMedia.js";
import {sharedFullStackPreviews as registry} from "./sharedPreviewRegistry.js";
import {trustedTanstackDevelopmentSources as snapshots} from "./tanstackDevelopmentSourceStore.js";
import {fetchOwnedNativeDevelopmentApplication} from "./tanstackNativeDevelopmentPreview.js";
import {createTanstackPreviewIdentity} from "./tanstackPreviewIdentity.js";
import {resolveToolchain,toolchainPolicy} from "./zoeToolchain.js";
import {tanstackNativePreviewAllowedHost} from "./tanstackPreviewRuntimePolicy.js";
import {measurePreviewWorkspace,previewWriteBudget} from "./previewWorkspaceStorage.js";
import {describe,it,expect,vi} from "vitest";
import {mkdtemp,rm,mkdir,writeFile,symlink} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {createHash,randomUUID} from "node:crypto";
import {detachedNativeAvMime,trustedInlineBinaryMime,WEBSITE_NATIVE_BINARY_MIME_BY_EXTENSION,type TanstackWorkerArtifactV1} from "@zoeskoul/build-executor-contracts";
import {verifyPublicMedia,recoverPublicMedia} from "./tanstackPublicMedia.js";
import {parseNativeApplicationHttpRequest} from "./tanstackNativeApplicationHttp.js";

const binaryFiles=[".png",".jpg",".webp",".avif",...Object.keys(WEBSITE_NATIVE_BINARY_MIME_BY_EXTENSION)].map(ext=>{
 const path="public/media/asset"+ext;
 const bytes=Buffer.from("fixture:"+ext);
 return {path,encoding:"base64" as const,mimeType:(detachedNativeAvMime(path)??trustedInlineBinaryMime(path))!,
   checksum:"sha256:"+createHash("sha256").update(bytes).digest("hex"),sizeBytes:bytes.length,data:bytes.toString("base64")};
});
const source={files:[{path:"src/index.tsx",content:binaryFiles.map(f=>JSON.stringify(f.path.slice(6)+"?v=123")).join(",")}],binaryFiles};
const artifact:Pick<TanstackWorkerArtifactV1,"files">={files:binaryFiles.map(f=>({path:"client"+f.path.slice(6),data:f.data,encoding:"base64"}))};
describe("authenticated public media",()=>{
 it("rejects missing admitted files, symlinks and changed compiled bytes",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"zoe-public-"));
  try{
   await mkdir(join(dir,"public/media"),{recursive:true});
   for(const file of binaryFiles)await writeFile(join(dir,file.path),Buffer.from(file.data,"base64"));
   await verifyPublicMedia(source,dir);await verifyPublicMedia(source,artifact);
   await expect(verifyPublicMedia({...source,binaryFiles:binaryFiles.map(f=>({...f,checksum:"sha256:"+"0".repeat(64)}))},dir)).rejects.toThrow("DIGEST");
   await expect(verifyPublicMedia(source,{...artifact,files:artifact.files.slice(1)})).rejects.toThrow("OUTPUT");
   await expect(verifyPublicMedia(source,{...artifact,files:artifact.files.map(f=>({...f,data:"AAAA"}))})).rejects.toThrow("OUTPUT");
   const first=join(dir,binaryFiles[0]!.path);
   await rm(first);await expect(verifyPublicMedia(source,dir)).rejects.toThrow();await symlink(join(dir,binaryFiles[1]!.path),first);
   await expect(verifyPublicMedia(source,dir)).rejects.toThrow("PATH_INVALID");
  }finally{await rm(dir,{recursive:true,force:true});}
 });
 it("matches cache keys, preserves bounded video ranges and refuses module transforms",()=>{
  const get=(path:string,range="")=>recoverPublicMedia(parseNativeApplicationHttpRequest({
    operation:"native-application-http",method:"GET",path,range,serverFn:false,host:"example.com",origin:"https://example.com",
    accept:"*/*",contentType:"",cookie:"",bodyBase64:""}),source);
  for(const file of binaryFiles.filter(f=>f.mimeType!=="application/pdf")){
    expect(get(file.path.slice(6)+"?v=123")).toMatchObject({status:200,headers:{"content-type":file.mimeType},bodyBase64:file.data});
  }
  expect(get("/media/asset.mp4?q=","bytes=1-3")).toMatchObject({status:206,headers:{"content-length":"3","content-range":"bytes 1-3/12"},bodyBase64:Buffer.from("ixt").toString("base64")});
  expect(get("/media/asset.mp4?q=","bytes=7-")).toMatchObject({status:206,headers:{"content-range":"bytes 7-11/12"},bodyBase64:Buffer.from(":.mp4").toString("base64")});
  expect(get("/media/asset.mp4?q=","bytes=12-")).toBeNull();
  expect(get("/media/asset.jpg?import")).toBeNull();
  expect(get("/media/missing.jpg")).toBeNull();
 });
});

describe.each(["oj","vite"] as const)("%s native media delivery",compiler=>{
 it("recovers concurrent exact ?q= image, video and font requests only on the authorized lease",async()=>{
  const buildProjectId="media_project",ownerKey="actor",sourceVersion=6;
  const policy=toolchainPolicy({ZOEBUILD_PREVIEW_TOOLCHAIN:compiler,ZOEBUILD_BUILD_TOOLCHAIN:"vite"});
  const adapter=resolveToolchain("preview",buildProjectId,policy);
  expect(adapter.name).toBe(compiler);
  expect(resolveToolchain("build",buildProjectId,policy).name).toBe("vite");
  // 2026-12-26 browser log, lines 108–123. Only the URLs are historical.
  const urls=[
    "/media/956008b3aa13d3d10ade53c8.jpg?q=",
    "/media/21228681771e1db14a2ef1a9.jpg?q=",
    "/media/5ff9471f5768efefbfe2dd7b.jpg?q=",
    "/media/0826b64d028f442c156b9bfd.jpg?q=",
    "/media/8be1a89cb529b8e0f2c10265.mp4?q=",
    "/media/5027c8f5cc2dca5d4492fa03.woff2?q=",
    "/media/cab3766d4032127866c07759.woff2?q=",
    "/media/a94946eb1fbc00f531998cc8.woff2?q=",
    "/media/hero%20image.jpg?q=",
  ];
  const names=urls.map(url=>decodeURIComponent(url.slice("/media/".length,-3)));
  const media=names.map(name=>{
    const file=binaryFiles.find(item=>item.path.endsWith(name.slice(name.lastIndexOf("."))))!;
    const bytes=file.mimeType==="video/mp4"?Buffer.from(file.data,"base64"):Buffer.from("fixture:"+name);
    return {...file,path:"public/media/"+name,data:bytes.toString("base64"),sizeBytes:bytes.length,
      checksum:"sha256:"+createHash("sha256").update(bytes).digest("hex")};
  });
  const files=[{path:"package.json",content:"{}"},{path:"pnpm-lock.yaml",content:"lock"},
    {path:PROJECT_DEPENDENCY_APPROVAL_PATH,content:"fixture"}];
  const {request}=splitDetachedTanstackBuildRequest({protocolVersion:1,operation:"production-build",
    stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",buildProjectId,sourceVersion,files,binaryFiles:media});
  const saved=await resolveDetachedTanstackBuildSource(request,async(_,file)=>
    Buffer.from(media.find(item=>item.path===file.path)!.data,"base64"));
  const identity=createTanstackPreviewIdentity(saved,"sha256:"+"a".repeat(64),adapter.name);
  const previewId="preview_"+randomUUID(),containerId="b".repeat(64);
  const root=await mkdtemp(join(tmpdir(),"media-")),dir=join(root,"zoeskoul-run-"+randomUUID());
  vi.stubEnv("ZOEBUILD_APPLICATION_PREVIEW_DOMAIN","pages.dev");
  try{
   await mkdir(join(dir,"public/media"),{recursive:true});
   for(const file of media)await writeFile(join(dir,file.path),Buffer.from(file.data,"base64"));
   await verifyPublicMedia(saved,dir);
   await verifyPublicMedia(saved,{files:media.map(f=>({path:"client"+f.path.slice(6),encoding:"base64",data:f.data}))});
   expect(previewWriteBudget(saved).files).toBeGreaterThan(0);
   registry.register({id:previewId,ownerKey,buildProjectId,sourceVersion,mode:"development",identity,containerId,
     basePath:"/preview/",createdAt:Date.now(),lastActivityAt:Date.now(),measureStorage:()=>measurePreviewWorkspace(root,dir),
     close:async()=>snapshots.revoke(previewId,containerId)});
   snapshots.registerFromAdmittedStart({previewId,ownerKey,buildProjectId,containerId,source:saved});
   expect((await registry.storageInventory(ownerKey)).storage?.bytes).toBeGreaterThan(0);
   const host=tanstackNativePreviewAllowedHost(buildProjectId,"pages.dev");
   const transport=vi.fn(async()=>({status:404,headers:{},bodyBase64:"",setCookies:[] as string[]}));
   const fetch=(path:string,options={},owner=ownerKey,version=sourceVersion)=>
     fetchOwnedNativeDevelopmentApplication({previewId,buildProjectId,sourceVersion:version,ownerKey:owner,
       request:{operation:"native-application-http",method:"GET",host,origin:"https://"+host,serverFn:false,
         path,range:"",accept:"*/*",contentType:"",cookie:"",bodyBase64:"",...options}},{registry,transport});
   await Promise.all(media.map(async(file,i)=>{
     const url=urls[i]!;
     expect(await fetch(url)).toMatchObject({sourceVersion,response:{status:200,headers:{"content-type":file.mimeType},bodyBase64:file.data}});
   }));
   const movie=urls[4]!;
   expect((await fetch(movie,{method:"HEAD"})).response).toMatchObject({status:200,bodyBase64:"",headers:{"content-length":"12"}});
   expect((await fetch(movie,{range:"bytes=1-3"})).response).toMatchObject({status:206,headers:{"content-range":"bytes 1-3/12"}});
   for(const suffix of ["&raw","&import","&q=","1"])expect((await fetch(movie+suffix)).response.status).toBe(404);
   expect((await fetch(movie,{serverFn:true})).response.status).toBe(404);
   for(const status of [401,403,302]){
     transport.mockResolvedValueOnce({status,headers:{},bodyBase64:"",setCookies:[]});
     expect((await fetch(movie)).response.status).toBe(status);
   }
   transport.mockResolvedValueOnce({status:404,headers:{},bodyBase64:"",setCookies:["a=b"]});
   expect((await fetch(movie)).response.status).toBe(404);
   await expect(fetch("/media/bad%ZZ.jpg?q=")).rejects.toThrow();
   await expect(fetch(movie,{},"another")).rejects.toThrow();
   await expect(fetch(movie,{},ownerKey,sourceVersion+1)).rejects.toThrow();
   transport.mockImplementationOnce(async()=>{
     await registry.close(previewId);
     return {status:404,headers:{},bodyBase64:"",setCookies:[]};
   });
   await expect(fetch(movie)).rejects.toThrow();
  }finally{
   vi.unstubAllEnvs();
   await registry.close(previewId);
   await rm(root,{recursive:true,force:true});
  }
 });
});

import {completePublicMedia,missingRenderedMedia} from "./tanstackPublicMedia.js";
import {createCandidateBrowserReader} from "./tanstackPreviewThumbnail.js";
import {readTanstackWorkerArtifact} from "./tanstackWorkerArtifact.js";
import {readFile} from "node:fs/promises";

describe("imported public resources through production verification",()=>{
  it("binds detached editor originals to dist before hashing, then verifies exact reads",async()=>{
    const root=await mkdtemp(join(tmpdir(),"app-import-"));
    const selected=[".jpg",".mp4",".wav",".woff2"].map(ext=>({
      ...binaryFiles.find(f=>f.path.endsWith(ext))!,path:"public/media/hero image"+ext,
    }));
    const request={protocolVersion:1 as const,operation:"production-build" as const,buildProjectId:"imported",sourceVersion:11,
      templateId:"tanstack-start-v1",stackId:"tanstack-start-v1",files:[...source.files,{path:"package.json",content:"{}"},{path:"pnpm-lock.yaml",content:"lock"}],binaryFiles:selected};
    const detached=splitDetachedTanstackBuildRequest(request);
    const resolved=await resolveDetachedTanstackBuildSource(detached.request,async(_,file)=>
      Buffer.from(selected.find(f=>f.path===file.path)!.data,"base64"));
    try{
      await mkdir(join(root,"dist/client/assets"),{recursive:true});
      await mkdir(join(root,"dist/server"));
      await mkdir(join(root,"public/media"),{recursive:true});
      await writeFile(join(root,"dist/server/server.js"),"export default {}");
      await writeFile(join(root,"dist/client/assets/main.js"),"export {}");
      for(const f of selected)await writeFile(join(root,f.path),Buffer.from(f.data,"base64"));
      await verifyPublicMedia(resolved,root);
      const omitted=await readTanstackWorkerArtifact(root);
      await expect(verifyPublicMedia(resolved,omitted)).rejects.toThrow("OUTPUT");
      expect(await missingRenderedMedia('<img src="/media/hero%20image.jpg?q=">',omitted)).toBe(true);
      expect(await missingRenderedMedia('<script>const unused=\'<img src="/media/old.jpg">\'</script><template><img src="/media/old.jpg"></template><img src="/media/old.jpg" loading="lazy">',omitted)).toBe(false);
      await completePublicMedia(resolved,root);
      const built=await readTanstackWorkerArtifact(root);
      expect(built.sha256).not.toBe(omitted.sha256);
      await verifyPublicMedia(resolved,built);
      const get=vi.fn(async(path:string)=>{
        const f=selected.find(f=>f.path==="public"+decodeURIComponent(path))!;
        return {status:200,headers:{"content-type":f.mimeType},bodyBase64:(await readFile(join(root,"dist/client",decodeURIComponent(path)))).toString("base64")};
      });
      for(const file of selected){
        const wire=file.path.slice(7).replace(" ","%20");
        for(const suffix of ["?q=","?cache=a-1","?v=2","?version=1","?t=0",""]){
          const reader=createCandidateBrowserReader(built,get);
          expect((await reader.read(wire+suffix,"*/*")).bodyBase64).toBe(file.data);
          expect(get).toHaveBeenLastCalledWith("/"+wire,"*/*");
        }
      }
      const count=get.mock.calls.length;
      for(const invalid of ["hero%20image.jpg?import","hero%20image.jpg?q","hero%20image.jpg?q=&v=1","..%2Fhero%20image.jpg","hero%2520image.jpg","missing.jpg"]){
        await expect(createCandidateBrowserReader(built,get).read("media/"+invalid,"*/*")).rejects.toThrow();
      }
      expect(get).toHaveBeenCalledTimes(count);
      const wrong=createCandidateBrowserReader(built,async()=>({status:200,headers:{"content-type":"text/html"},bodyBase64:selected[0]!.data}));
      await expect(wrong.read("media/hero%20image.jpg?q=","*/*")).rejects.toThrow();
      expect(wrong.failureCode()).toBe("BROWSER_RELAY_FAILURE");
      await completePublicMedia(resolved,root);
      expect((await readTanstackWorkerArtifact(root)).sha256).toBe(built.sha256);
      const collision=join(root,"dist/client/media/hero image.jpg");
      const changed=Buffer.alloc(selected[0]!.sizeBytes,0x12);
      await writeFile(collision,changed);
      await expect(completePublicMedia(resolved,root)).rejects.toThrow("OUTPUT");
      expect(await readFile(collision)).toEqual(changed);
      await rm(join(root,"dist/client/media"),{recursive:true});
      await symlink(join(root,"public/media"),join(root,"dist/client/media"));
      await expect(completePublicMedia(resolved,root)).rejects.toThrow("OUTPUT");
    }finally{await rm(root,{recursive:true,force:true});}
  });
});
