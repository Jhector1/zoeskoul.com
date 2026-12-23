import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
import {thumbnailCaptureDelay, thumbnailRetryDelay, THUMBNAIL_MAX_ATTEMPTS} from "./projectThumbnailRetry";
describe("interactive thumbnail priority",()=>{
  it("waits for thirty quiet seconds for automatic capture",()=>{
    expect(thumbnailCaptureDelay({refresh:false,paused:false,idleMs:0})).toBe(30_000);
    expect(thumbnailCaptureDelay({refresh:false,paused:false,idleMs:29_000})).toBe(1_000);
    expect(thumbnailCaptureDelay({refresh:false,paused:false,idleMs:30_000})).toBe(0);
  });
  it("does not start while editing even after the quiet period",()=>{
    expect(thumbnailCaptureDelay({refresh:false,paused:true,idleMs:120_000})).toBe(30_000);
    expect(thumbnailCaptureDelay({refresh:true,paused:true,idleMs:120_000})).toBe(30_000);
  });
  it("preserves the explicit refresh delay",()=>{
    expect(thumbnailCaptureDelay({refresh:true,paused:false,idleMs:0})).toBe(12_000);
    expect(thumbnailCaptureDelay({refresh:true,paused:false,idleMs:12_000})).toBe(0);
  });
  it("defers new captures while HMR is reconnecting without aborting the current capture effect",()=>{
    expect(thumbnailCaptureDelay({refresh:false,paused:false,idleMs:120_000,previewReady:false})).toBe(30_000);
    expect(thumbnailCaptureDelay({refresh:true,paused:false,idleMs:120_000,previewReady:false})).toBe(30_000);
    expect(thumbnailCaptureDelay({refresh:false,paused:false,idleMs:120_000,previewReady:true})).toBe(0);
    const hook=readFileSync(new URL("../../components/builder/useReactDevelopmentPreview.ts",import.meta.url),"utf8");
    expect(hook).toContain("previewReady:thumbnailReadyRef.current");
    expect(hook).toContain("[thumbnailEligible,currentPreviewId,input.buildProjectId,input.sourceVersion,thumbnailKey,input.thumbnailsEnabled]");
    expect(hook).not.toContain("[thumbnailReady,currentPreviewId");
  });
  it("retains bounded transient retry and rejects stale/auth retries",()=>{
    expect(THUMBNAIL_MAX_ATTEMPTS).toBe(3);
    expect(thumbnailRetryDelay(1,503)).toBe(8_000);
    expect(thumbnailRetryDelay(2,429)).toBe(20_000);
    expect(thumbnailRetryDelay(3,503)).toBeNull();
    for(const status of [401,403,404,409])expect(thumbnailRetryDelay(1,status)).toBeNull();
  });
});
