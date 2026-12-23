import {describe,expect,it} from "vitest";
import {ZOEBUILD_MEDIA_LIMITS as media,ZOEBUILD_PROJECT_LIMITS as project,isZoeBuildMediaByteLengthAllowed as allowed} from "./zoebuildResourcePolicy";

describe("canonical new buffered media admission",()=>{
 const cases=[
  {kind:"image",origin:"generated",mimeType:"image/png",lane:"buffered-image",max:media.restrictedImageBytes},
  {kind:"image",origin:"uploaded",mimeType:"image/jpeg",lane:"buffered-image",max:media.imageBytes},
  {kind:"video",origin:"generated",mimeType:"video/mp4",lane:"buffered-video",max:media.generatedVideoBytes},
  {kind:"video",origin:"uploaded",mimeType:"video/mp4",lane:"buffered-video",max:project.maxBinaryFileBytes},
 ] as const;
 for(const {lane,max,...scope} of cases)it(`${scope.origin} ${scope.kind} exact canonical boundary`,()=>{
  const check=(byteLength:unknown)=>allowed({...scope,visibility:"private",byteLength},lane);
  expect(check(1)).toBe(true);expect(check(max)).toBe(true);
  for(const invalid of [0,-1,1.5,NaN,Infinity,"1",max+1])expect(check(invalid)).toBe(false);
 });
 it("keeps generation budgets inside buffered transport",()=>{
  expect(media.generatedVideoBytes).toBeLessThanOrEqual(project.maxBinaryFileBytes);
  expect(media.restrictedImageBytes).toBeLessThanOrEqual(media.imageBytes);
 });
 it("rejects the wrong kind, origin, visibility and MIME in buffered video",()=>{
  const base={kind:"video",origin:"uploaded",visibility:"private",mimeType:"video/mp4",byteLength:1};
  for(const invalid of [{kind:"image"},{origin:"unknown"},{visibility:"public"},{mimeType:"image/png"}])expect(allowed({...base,...invalid},"buffered-video")).toBe(false);
 });
 it("does not reinterpret existing streamed private original metadata as buffered intake",()=>{
  const base={kind:"video",origin:"uploaded",visibility:"private",mimeType:"video/mp4",byteLength:project.maxBinaryFileBytes+1};
  expect(allowed(base,"metadata")).toBe(true);expect(allowed(base,"receipt")).toBe(true);expect(allowed(base,"buffered-video")).toBe(false);
 });
});
