import { ZOEBUILD_MEDIA_LIMITS } from "@zoeskoul/build-application/project-file-types";
import {describe,it,expect} from "vitest";
import {privateMediaPath,readPrivateMediaPage,readPrivateProjectMediaPage,uploadPrivateProjectImage,uploadPrivateProjectFile,uploadPrivateProjectVideo,projectUploadKind,uploadPrivateProjectAsset} from "./projectMediaClient";
const project="project-001";
const id=`asset_${"a".repeat(32)}`;
const asset={id,kind:"image",origin:"uploaded",mimeType:"image/png",width:10,height:10,
  byteLength:256,altText:null,previewPath:privateMediaPath(project,id)};
describe("AI4B4B private media client boundary",()=>{
  it("only accepts expected same-origin project media URLs",()=>{
    expect(privateMediaPath(project,id)).toBe(`/api/build/projects/${project}/media/${id}`);
    expect(()=>privateMediaPath(project,"../../etc/passwd")).toThrow();
    expect(()=>readPrivateMediaPage({ok:true,items:[{...asset,previewPath:"https://example.com/image"}],nextCursor:null},project)).toThrow();
    expect(()=>readPrivateMediaPage({ok:true,items:[asset],nextCursor:null},"another-project")).toThrow();
  });
  it("rejects HTML, SVG, malformed metadata and duplicate rows",()=>{
    expect(()=>readPrivateMediaPage({ok:true,items:[{...asset,mimeType:"image/svg+xml"}],nextCursor:null},project)).toThrow();
    expect(()=>readPrivateMediaPage({ok:true,items:[{...asset,byteLength:Infinity}],nextCursor:null},project)).toThrow();
    expect(()=>readPrivateMediaPage({ok:true,items:[asset,asset],nextCursor:null},project)).toThrow();
    expect(()=>readPrivateMediaPage({ok:true,items:[],nextCursor:"../../escape"},project)).toThrow();
    expect(()=>readPrivateMediaPage({ok:true,items:Array(41).fill(asset),nextCursor:null},project)).toThrow();
  });
  it("lists generated video in the media manager without passing it to image-only import clients",()=>{
    const video={...asset,id:"asset_"+"b".repeat(32),kind:"video",mimeType:"video/mp4",origin:"generated",previewPath:privateMediaPath(project,"asset_"+"b".repeat(32))};
    const page={ok:true,items:[asset,video],nextCursor:null};
    expect(readPrivateProjectMediaPage(page,project).items).toEqual([asset,video]);
    expect(readPrivateMediaPage(page,project).items).toEqual([asset]);
    expect(()=>readPrivateProjectMediaPage({...page,items:[{...video,origin:"uploaded"}]},project)).toThrow();
    expect(readPrivateProjectMediaPage({...page,items:[{...video,origin:"uploaded",originalFileName:"clip.mp4"}]},project).items[0]).toMatchObject({origin:"uploaded",originalFileName:"clip.mp4"});
  });
  it("reads safe metadata without exposing bucket keys or remote provider URLs",()=>{
    expect(readPrivateMediaPage({ok:true,items:[asset],nextCursor:null},project)).toEqual({items:[asset],nextCursor:null});
    expect(readPrivateMediaPage({ok:true,items:[],nextCursor:null},project)).toEqual({items:[],nextCursor:null});
  });
});

it("uses the same exact uploaded image receipt for manual and chat uploads",async()=>{
 const file=new File([new Uint8Array(256)],"logo.png",{type:"image/png"});
 const signal=new AbortController().signal;
 const upload=async()=>Response.json({ok:true,asset});
 expect(await uploadPrivateProjectImage(project,file,signal,upload)).toEqual(asset);
 await expect(uploadPrivateProjectImage(project,file,signal,async()=>Response.json({ok:true,asset:{...asset,previewPath:"/foreign"}}))).rejects.toThrow();
 await expect(uploadPrivateProjectImage(project,file,signal,async()=>Response.json({ok:true,asset:{...asset,byteLength:12}}))).rejects.toThrow();
 await expect(uploadPrivateProjectImage(project,new File(["pdf"],"file.pdf",{type:"application/pdf"}),signal,async()=>{throw Error("must not dispatch");})).rejects.toThrow("Choose a PNG");
});

it("checks document receipt name, scope, kind, bytes and download path",async()=>{
 const file=new File(["hello"],"Notes.txt",{type:""}),signal=new AbortController().signal;
 const doc={...asset,kind:"file",origin:"uploaded",originalFileName:file.name,mimeType:"text/plain",width:null,height:null,byteLength:file.size};
 const transport:typeof fetch=async(url,init)=>{expect(url).toBe(privateMediaPath(project));expect(new Headers(init?.headers).get("X-Zoe-File-Name")).toBe("Notes.txt");return Response.json({ok:true,asset:doc});};
 expect(await uploadPrivateProjectFile(project,file,signal,transport)).toEqual(doc);
 expect(readPrivateMediaPage({ok:true,items:[doc],nextCursor:null},project).items).toEqual([]);
 for(const change of [{originalFileName:"Other.txt"},{previewPath:"https://foreign.invalid"},{byteLength:99},{mimeType:"text/html"},{origin:"generated"}])await expect(uploadPrivateProjectFile(project,file,signal,async()=>Response.json({ok:true,asset:{...doc,...change}}))).rejects.toThrow();
});

it("sends the selected folder and validates its actual upload receipt",async()=>{
 const folderId=`folder_${"a".repeat(32)}`,file=new File([new Uint8Array(256)],"logo.png",{type:"image/png"}),signal=new AbortController().signal;
 const moved={...asset,organization:{folderId:null,displayName:"logo.png"}};
 const send:typeof fetch=async(url,init)=>{expect(url).toBe(privateMediaPath(project));expect(new Headers(init?.headers).get("X-Zoe-Upload-Folder")).toBe(folderId);expect(new Headers(init?.headers).get("X-Zoe-File-Name")).toBe("logo.png");return Response.json({ok:true,asset:moved});};
 expect(await uploadPrivateProjectImage(project,file,signal,send,folderId)).toEqual(moved);
 await expect(uploadPrivateProjectImage(project,file,signal,async()=>Response.json({ok:true,asset}),folderId)).rejects.toThrow();
 const docFile=new File(["hello"],"Notes.txt"),doc={...asset,kind:"file",originalFileName:docFile.name,mimeType:"text/plain",width:null,height:null,byteLength:docFile.size,organization:{folderId,displayName:null}};
 expect(await uploadPrivateProjectFile(project,docFile,signal,async(_url,init)=>{expect(new Headers(init?.headers).get("X-Zoe-Upload-Folder")).toBe(folderId);return Response.json({ok:true,asset:doc});},folderId)).toEqual(doc);
});

it("verifies the uploaded MP4 receipt and uses the shared authenticated upload transport",async()=>{
 const file=new File([Uint8Array.of(1,2,3)],"clip.mp4",{type:"video/mp4"});
 const clip={...asset,kind:"video",origin:"uploaded",mimeType:"video/mp4",originalFileName:file.name,byteLength:file.size};
 const signal=new AbortController().signal;
 expect(await uploadPrivateProjectVideo(project,file,signal,async(_url,init)=>{
  const headers=new Headers(init?.headers);expect(headers.get("Content-Type")).toBe("video/mp4");expect(headers.get("X-Zoe-File-Name")).toBe("clip.mp4");return Response.json({ok:true,asset:clip});
 })).toEqual(clip);
 for(const change of [{originalFileName:"another.mp4"},{origin:"generated",originalFileName:undefined},{byteLength:9}])await expect(uploadPrivateProjectVideo(project,file,signal,async()=>Response.json({ok:true,asset:{...clip,...change}}))).rejects.toThrow();
});

it("distinguishes storage exhaustion from the current buffered transport limit",async()=>{
 const file=new File([Uint8Array.of(1,2,3)],"clip.mp4",{type:"video/mp4"}),signal=new AbortController().signal;
 await expect(uploadPrivateProjectVideo(project,file,signal,async()=>Response.json({ok:false,code:"MEDIA_STORAGE_CAPACITY_REQUIRED"},{status:409}))).rejects.toThrow("Not enough available account storage");
 await expect(uploadPrivateProjectVideo(project,file,signal,async()=>new Response(null,{status:413}))).rejects.toThrow("upload transport limit");
});

it("lists quota-sized uploaded originals without widening generated media receipts",()=>{
 const byteLength=80*1024**3;
 const file={...asset,kind:"file",mimeType:"application/pdf",originalFileName:"Report.pdf",width:null,height:null,byteLength};
 const video={...asset,kind:"video",mimeType:"video/mp4",originalFileName:"clip.mp4",byteLength};
 for(const row of [file,video])expect(readPrivateProjectMediaPage({ok:true,items:[row],nextCursor:null},project).items[0].byteLength).toBe(byteLength);
 expect(()=>readPrivateProjectMediaPage({ok:true,items:[{...video,origin:"generated",originalFileName:undefined}],nextCursor:null},project)).toThrow();
});

it("accepts large private raster receipts while retaining generated image bounds",async()=>{
 const file=new File([new Uint8Array(ZOEBUILD_MEDIA_LIMITS.restrictedImageBytes+1)],"large.png",{type:"image/png"});
 const large={...asset,byteLength:file.size,organization:{folderId:null,displayName:file.name}};
 expect(projectUploadKind(file)).toBe("image");
 expect(()=>readPrivateProjectMediaPage({ok:true,items:[{...large,origin:"generated"}],nextCursor:null},project)).toThrow();
 expect(()=>readPrivateProjectMediaPage({ok:true,items:[{...large,mimeType:"image/avif",organization:undefined}],nextCursor:null},project)).toThrow();
 expect(readPrivateProjectMediaPage({ok:true,items:[{...large,origin:"generated",byteLength:ZOEBUILD_MEDIA_LIMITS.restrictedImageBytes}],nextCursor:null},project).items[0]?.byteLength).toBe(ZOEBUILD_MEDIA_LIMITS.restrictedImageBytes);
 const session={assetId:id,phase:"ready",byteLength:file.size,partBytes:ZOEBUILD_MEDIA_LIMITS.originalPartBytes,partCount:Math.ceil(file.size/ZOEBUILD_MEDIA_LIMITS.originalPartBytes),receivedParts:Array.from({length:Math.ceil(file.size/ZOEBUILD_MEDIA_LIMITS.originalPartBytes)},(_,i)=>i+1)};
 const transport:typeof fetch=async(url)=>{expect(String(url)).toContain("/multipart");return Response.json({ok:true,session,asset:large});};
 expect(await uploadPrivateProjectAsset(project,file,new AbortController().signal,transport,undefined,undefined,true)).toEqual(large);
 const renamed={...large,organization:{folderId:null,displayName:"renamed.png"}};
 expect(await uploadPrivateProjectAsset(project,file,new AbortController().signal,async()=>Response.json({ok:true,session,asset:renamed}),undefined,undefined,true)).toEqual(renamed);
 await expect(uploadPrivateProjectAsset(project,file,new AbortController().signal,async()=>Response.json({ok:true,session,asset:{...large,byteLength:1}}),undefined,undefined,true)).rejects.toThrow();
});

it("retains the exact root WebP name even when browser MIME metadata is missing",async()=>{
 const file=new File([new Uint8Array(256)],"My artwork.webp",{type:""}),signal=new AbortController().signal;
 const receipt={...asset,mimeType:"image/webp",organization:{folderId:null,displayName:file.name}};
 expect(projectUploadKind(file)).toBe("image");
 expect(await uploadPrivateProjectImage(project,file,signal,async(_url,init)=>{
  const h=new Headers(init?.headers);expect(h.get("Content-Type")).toBe("image/webp");expect(h.get("X-Zoe-File-Name")).toBe(encodeURIComponent(file.name));
  return Response.json({ok:true,asset:receipt});
 })).toEqual(receipt);
 const mismatch=new File([new Uint8Array(256)],"My artwork.webp",{type:"image/png"});
 expect(projectUploadKind(mismatch)).toBeNull();
});
it("reports a bounded server failure code without exposing arbitrary upstream text",async()=>{
 const file=new File([new Uint8Array(256)],"Logo.webp",{type:"image/webp"});
 const err=await uploadPrivateProjectImage(project,file,new AbortController().signal,async()=>Response.json({ok:false,code:"BUILD_MEDIA_IMAGE_DECODE_INVALID",message:"do-not-render-secret"},{status:400})).catch(e=>e);
 expect(err.message).toContain("BUILD_MEDIA_IMAGE_DECODE_INVALID");expect(err.message).not.toContain("do-not-render-secret");
});

it("lists high-resolution originals in Manage without offering them to processing pickers",()=>{
 const original={...asset,width:9151,height:7259};
 const page={ok:true,items:[original],nextCursor:null};
 expect(readPrivateProjectMediaPage(page,project).items).toEqual([original]);
 expect(readPrivateMediaPage(page,project).items).toEqual([]);
});

it("decodes only bounded native source metadata without exposing object identity",()=>{
 const sourceFiles={sourceVersion:3,files:[{nodeId:"node_font",path:"public/fonts/site.woff2",mimeType:"font/woff2",byteLength:120,objectKey:"private"}]};
 const page={ok:true,items:[],nextCursor:null,sourceFiles};
 expect(readPrivateProjectMediaPage(page,project).sourceFiles).toEqual({sourceVersion:3,files:[{nodeId:"node_font",path:"public/fonts/site.woff2",mimeType:"font/woff2",byteLength:120}]});
 expect(()=>readPrivateProjectMediaPage({...page,sourceFiles:{...sourceFiles,files:[{...sourceFiles.files[0],path:"../secret"}]}},project)).toThrow();
 expect(()=>readPrivateProjectMediaPage({...page,sourceFiles:{...sourceFiles,files:[sourceFiles.files[0],sourceFiles.files[0]]}},project)).toThrow();
});
