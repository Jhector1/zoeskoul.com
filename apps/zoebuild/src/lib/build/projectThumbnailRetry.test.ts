import { describe,expect,it } from "vitest";
import { THUMBNAIL_INITIAL_DELAY_MS,THUMBNAIL_MAX_ATTEMPTS,thumbnailRetryDelay,isThumbnailCaptureReceipt } from "./projectThumbnailRetry";
describe("bounded idle thumbnail retries",()=>{
  it("waits 12 seconds and permits only two additional attempts",()=>{
    expect(THUMBNAIL_INITIAL_DELAY_MS).toBe(12000);
    expect(THUMBNAIL_MAX_ATTEMPTS).toBe(3);
    expect([1,2,3,4].map(n=>thumbnailRetryDelay(n,503))).toEqual([8000,20000,null,null]);
  });
  it("accepts only an exact JSON capture receipt",async()=>{
    const response=(value:unknown)=>Response.json(value);
    expect(await isThumbnailCaptureReceipt(response({ok:true,sourceVersion:7}),7)).toBe(true);
    for(const value of [{ok:true,sourceVersion:6},{ok:false,sourceVersion:7},null])
      expect(await isThumbnailCaptureReceipt(response(value),7)).toBe(false);
    expect(await isThumbnailCaptureReceipt(new Response("<html>Login</html>"),7)).toBe(false);
  });
  it("does not automatically replay an explicit replacement with an uncertain result",()=>{
    for(const status of [null,429,502,503,504])expect(thumbnailRetryDelay(1,status,true)).toBeNull();
  });
  it("retries transient network and capacity failures, not stale or unauthorized requests",()=>{
    for(const status of [null,429,502,503,504])expect(thumbnailRetryDelay(1,status)).toBe(8000);
    for(const status of [200,400,401,403,404,409,413,422,500])expect(thumbnailRetryDelay(1,status)).toBeNull();
  });
});
