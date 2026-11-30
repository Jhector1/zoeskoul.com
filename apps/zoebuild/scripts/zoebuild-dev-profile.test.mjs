import test from "node:test";
import assert from "node:assert/strict";
import {applyNativeDevelopmentProfile,nativeDevelopmentProfile} from "./zoebuild-dev-profile.mjs";
test("canonical profile needs no manual rollout flags and overrides stale off switches",()=>{
  const env={ZOEBUILD_MANAGED_R2_READS:"0",ZOEBUILD_DETACHED_MEDIA_PREVIEW_START_ENABLED:"false",GEMINI_API_KEY:"keep",ZOEBUILD_VIDEO_PILOT_ENABLED:"0"};
  applyNativeDevelopmentProfile(env);
  for(const [key,value] of Object.entries(nativeDevelopmentProfile))assert.equal(env[key],value);
  assert.equal(env.GEMINI_API_KEY,"keep");assert.equal(env.ZOEBUILD_VIDEO_PILOT_ENABLED,"0");
  assert.equal(env.ZOEBUILD_MANAGED_R2_WRITES,undefined);
  assert.equal(env.ZOEBUILD_DEV_WATCH_INTERVAL_MS,"30000");
});
