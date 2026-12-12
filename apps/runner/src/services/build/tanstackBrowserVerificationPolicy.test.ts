import {describe,expect,it} from "vitest";
import {browserVerificationWindowMs,createRendererAdmission,THUMBNAIL_WINDOW_MS,VERIFICATION_SLOT_WAIT_MS} from "./tanstackBrowserVerificationPolicy.js";
describe("candidate renderer budget and admission",()=>{
  it("bounds workload and leaves thumbnails unchanged",()=>{
    expect(THUMBNAIL_WINDOW_MS).toBe(40_000);
    expect(browserVerificationWindowMs(0)).toBe(85_000);
    expect(browserVerificationWindowMs(16)).toBe(133_000);
    for(const n of [-1,17,NaN,Infinity,1.5])expect(()=>browserVerificationWindowMs(n)).toThrow();
  });
  it("allows the active thumbnail to finish without letting new thumbnails overtake the candidate",async()=>{
    let wake!:()=>void;
    const claim=createRendererAdmission(()=>0,()=>new Promise<void>(r=>{wake=r;}));
    const release=await claim("thumbnail",()=>true);
    const candidate=claim("verification",()=>true);
    await expect(claim("thumbnail",()=>true)).rejects.toMatchObject({code:"BROWSER_RENDERER_BUSY"});
    await expect(claim("verification",()=>true)).rejects.toMatchObject({code:"BROWSER_RENDERER_BUSY"});
    release();wake();const done=await candidate;
    release();await expect(claim("thumbnail",()=>true)).rejects.toMatchObject({code:"BROWSER_RENDERER_BUSY"});
    done();(await claim("thumbnail",()=>true))();
  });
  it("bounds admission and releases the waiter after timeout",async()=>{
    let now=0;
    const claim=createRendererAdmission(()=>now,async ms=>{now+=ms;});
    const release=await claim("thumbnail",()=>true);
    await expect(claim("verification",()=>true)).rejects.toMatchObject({code:"BROWSER_RENDERER_BUSY"});
    expect(now).toBe(VERIFICATION_SLOT_WAIT_MS);
    release();(await claim("verification",()=>true))();
  });
  it("fails closed when cleanup is unverified",async()=>{
    let available=true;
    const claim=createRendererAdmission(()=>0,async()=>{available=false;});
    const release=await claim("thumbnail",()=>available);
    await expect(claim("verification",()=>available)).rejects.toMatchObject({code:"BROWSER_RENDERER_UNAVAILABLE"});
    release();await expect(claim("thumbnail",()=>available)).rejects.toMatchObject({code:"BROWSER_RENDERER_UNAVAILABLE"});
  });
});
