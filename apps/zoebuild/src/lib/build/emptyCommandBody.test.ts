import {describe,it,expect} from "vitest";
import {hasEmptyCommandBody} from "./emptyCommandBody";
const url="https://build.example.com/command";
const request=(body?:BodyInit,headers?:HeadersInit)=>new Request(url,{method:"POST",body,headers});
describe("payload-free command admission",()=>{
 it("accepts absent or adapter-wrapped zero-byte bodies",async()=>{
  for(const req of [request(),request(""),request(new Uint8Array(0),{"content-length":"0"})])expect(await hasEmptyCommandBody(req)).toBe(true);
 });
 it("rejects any actual payload even with a false zero length",async()=>{
  for(const req of [request("{}"),request("x",{"content-length":"0"}),request("",{"content-length":"12"})])expect(await hasEmptyCommandBody(req)).toBe(false);
 });
 it("rejects consumed and locked streams",async()=>{
  const consumed=request("");await consumed.text();expect(await hasEmptyCommandBody(consumed)).toBe(false);
  const locked=request("");const reader=locked.body!.getReader();try{expect(await hasEmptyCommandBody(locked)).toBe(false);}finally{reader.releaseLock();}
 });
});
