import {describe,it,expect} from "vitest";
import {ZOEBUILD_RENDERER_LIMITS as limits} from "@zoeskoul/build-executor-contracts";
import {compiledAssetBase64Chunks,decodedAssetBytes} from "./compiledAssetRelay.js";

describe("canonical compiled asset chunks",()=>{
 it.each([0,1,2])("preserves exact decoded bytes at Base64 padding boundary %s",pad=>{
  const size=limits.responseBodyBytes+3+pad, data=Buffer.alloc(size,0xad).toString("base64");
  const chunks=[...compiledAssetBase64Chunks(data)];
  expect(chunks.length).toBe(Math.ceil(size/limits.compiledAssetChunkBytes));
  expect(chunks.join("")).toBe(data);
  expect(chunks.reduce((sum,chunk)=>sum+decodedAssetBytes(chunk),0)).toBe(size);
  for(const chunk of chunks)expect(Buffer.byteLength(JSON.stringify({bodyBase64:chunk})+"\n")).toBeLessThan(limits.responseFrameBytes);
 });
 it("rejects a small response or malformed encoding",()=>{
  expect(()=>[...compiledAssetBase64Chunks("AAAA")]).toThrow();
  const value=Buffer.alloc(limits.responseBodyBytes+1).toString("base64");
  expect(()=>[...compiledAssetBase64Chunks("!"+value.slice(1))]).toThrow();
 });
});
