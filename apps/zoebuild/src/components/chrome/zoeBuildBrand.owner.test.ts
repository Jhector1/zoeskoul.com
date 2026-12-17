import {readFileSync} from "node:fs";
import {inflateSync} from "node:zlib";
import {describe, expect, it} from "vitest";
import {ZOE_BUILD_LOGO_PATH} from "./zoeBuildBrand";
const read=(relative:string)=>readFileSync(new URL(relative,import.meta.url),"utf8");
describe("ZoeBuild product brand",()=>{
 it("uses one local logo for the header and browser icon without changing shared branding",()=>{
  expect(read("./ZoeBuildHeader.tsx")).toContain("<ZoeBuildLogoMark />");
  expect(read("./ZoeBuildHeader.tsx")).not.toContain("ZoeSkoulLogoMark");
  expect(read("./ZoeBuildLogoMark.tsx")).toContain("src={ZOE_BUILD_LOGO_PATH}");
  expect(read("../../app/layout.tsx")).toContain("url: ZOE_BUILD_LOGO_PATH");
  expect(read("../../app/layout.tsx")).toContain("preferenceAppearanceScript()");
  expect(ZOE_BUILD_LOGO_PATH).toBe("/zoebuild-logo.png");
  const png=readFileSync(new URL("../../../public"+ZOE_BUILD_LOGO_PATH,import.meta.url));
  expect(png.subarray(0,8).toString("hex")).toBe("89504e470d0a1a0a");
  expect([png.readUInt32BE(16),png.readUInt32BE(20)]).toEqual([202,202]);
  expect([png[24],png[25],png[28]]).toEqual([8,6,0]); // 8-bit RGBA, non-interlaced
  const chunks:Buffer[]=[];
  for(let offset=8;offset+12<=png.length;){
   const length=png.readUInt32BE(offset);
   if(png.toString("ascii",offset+4,offset+8)==="IDAT") chunks.push(png.subarray(offset+8,offset+8+length));
   offset+=length+12;
  }
  const pixels=inflateSync(Buffer.concat(chunks));
  const stride=1+202*4;
  expect(pixels.length).toBe(stride*202);
  // The canonical PNG uses unfiltered scanlines. Inspect actual alpha, not just the PNG header.
  for(let y=0;y<202;y++) expect(pixels[y*stride]).toBe(0);
  const pixel=(x:number,y:number)=>Array.from(pixels.subarray(y*stride+1+x*4,y*stride+1+x*4+4));
  for(const [x,y] of [[0,0],[201,0],[0,201],[201,201],[100,100],[100,40]]) expect(pixel(x,y)[3]).toBe(0);
  expect(pixel(50,100)).toEqual([22,78,52,255]);
  expect(pixel(125,45)).toEqual([221,160,44,255]);
  expect(read("./ZoeBuildLogoMark.tsx")).not.toMatch(/\bbg-|rounded-lg|overflow-hidden/);
 });
});
