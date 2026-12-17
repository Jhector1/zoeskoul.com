import {it,expect} from "vitest";
import {createHash,randomBytes} from "node:crypto";
import {mkdtemp,rm,readdir,statfs} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import sharp from "sharp";
import {R2_ORIGINAL_RANGE_BYTES} from "@zoeskoul/build-application";
import {inspectMultipartRaster} from "./privateMultipartRaster";
const hash=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
it("decodes an actual PNG larger than the buffered envelope through bounded scratch ranges",async()=>{
 const root=await mkdtemp(join(tmpdir(),"zoe-raster-test-"));
 try{
  const width=4096,height=2048;
  const bytes=await sharp(randomBytes(width*height*3),{raw:{width,height,channels:3}}).png({compressionLevel:0}).toBuffer();
  expect(bytes.length).toBeGreaterThan(20*1024**2);
  let max=0;
  const read=async(start:number,end:number)=>{
   if(process.platform==="linux")expect(await readdir(root)).toEqual([]);
   max=Math.max(max,end-start+1);return bytes.subarray(start,end+1);
  };
  expect(await inspectMultipartRaster({byteLength:bytes.length,sha256:hash(bytes),mimeType:"image/png"},read,root)).toEqual({width,height,durationMs:null});
  expect(max).toBe(R2_ORIGINAL_RANGE_BYTES);expect(await readdir(root)).toEqual([]);
 }finally{await rm(root,{recursive:true,force:true});}
},20000);
it("never promotes a corrupt or interrupted original, and cleans private scratch",async()=>{
 const root=await mkdtemp(join(tmpdir(),"zoe-raster-test-"));
 try{
  const bytes=await sharp({create:{width:8,height:8,channels:3,background:"red"}}).png().toBuffer();
  const input={byteLength:bytes.length,sha256:hash(bytes),mimeType:"image/png"};
  await expect(inspectMultipartRaster({...input,sha256:"0".repeat(64)},async()=>bytes,root)).rejects.toThrow("DIGEST_MISMATCH");
  await expect(inspectMultipartRaster(input,async()=>{throw Error("R2 unavailable");},root)).rejects.toThrow("R2 unavailable");
  await expect(inspectMultipartRaster({...input,mimeType:"image/jpeg"},async()=>bytes,root)).rejects.toThrow("SIGNATURE_INVALID");
  expect(await readdir(root)).toEqual([]);
 }finally{await rm(root,{recursive:true,force:true});}
});

it("defers before remote reads when the worker scratch volume cannot stage the original",async()=>{
 const root=await mkdtemp(join(tmpdir(),"zoe-raster-test-"));
 try{
  const disk=await statfs(root,{bigint:true});
  const available=disk.bavail*disk.bsize;
  if(available>=BigInt(Number.MAX_SAFE_INTEGER))throw Error("fixture scratch too large");
  let read=false;
  await expect(inspectMultipartRaster({byteLength:Number(available)+1,sha256:"a".repeat(64),mimeType:"image/png"},async()=>{read=true;return new Uint8Array();},root)).rejects.toThrow("SCRATCH_UNAVAILABLE");
  expect(read).toBe(false);expect(await readdir(root)).toEqual([]);
 }finally{await rm(root,{recursive:true,force:true});}
});

it("uses the same full pixel decoder for PNG, JPEG and WebP file-backed originals",async()=>{
 const root=await mkdtemp(join(tmpdir(),"zoe-raster-test-"));
 try{
  const raster=()=>sharp({create:{width:40,height:20,channels:3,background:"#234567"}});
  for(const [mimeType,bytes] of [["image/png",await raster().png().toBuffer()],["image/jpeg",await raster().jpeg().toBuffer()],["image/webp",await raster().webp().toBuffer()]] as const){
   expect(await inspectMultipartRaster({byteLength:bytes.length,sha256:hash(bytes),mimeType},async(start,end)=>bytes.subarray(start,end+1),root)).toEqual({width:40,height:20,durationMs:null});
  }
  expect(await readdir(root)).toEqual([]);
 }finally{await rm(root,{recursive:true,force:true});}
});

it("retains an actual high-resolution PNG original without a full raster decode",async()=>{
 const root=await mkdtemp(join(tmpdir(),"zoe-large-original-"));
 try{
  // Same 66.4MP dimensions as the reported artwork, no fixture customer data.
  const width=9151,height=7259;
  const bytes=await sharp({create:{width,height,channels:3,background:"white"},limitInputPixels:false}).png().toBuffer();
  expect(bytes.length).toBeLessThan(20*1024**2);
  const metadata=await inspectMultipartRaster({byteLength:bytes.length,sha256:hash(bytes),mimeType:"image/png"},async(start,end)=>bytes.subarray(start,end+1),root);
  expect(metadata).toEqual({width,height,durationMs:null});
  const {inspectPrivateRaster,inspectPrivateOriginalRaster}=await import("./privateRasterInspection");
  await expect(inspectPrivateOriginalRaster(bytes,"image/png")).resolves.toEqual({mimeType:"image/png",width,height});
  await expect(inspectPrivateRaster(bytes,"image/png")).rejects.toThrow();
  expect(await readdir(root)).toEqual([]);
 }finally{await rm(root,{recursive:true,force:true});}
},30000);
