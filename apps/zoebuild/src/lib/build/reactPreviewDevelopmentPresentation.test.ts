import { test } from "vitest";
import assert from "node:assert/strict";
import { isNativePreviewTerminal,nativePreviewProgress } from "./reactPreviewDevelopmentPresentation";
import { isTrustedDevelopmentPreviewRoot } from "./reactDevelopmentPreviewDocumentRoot";

test("paused and failed preview presentation never reports stale progress",()=>{
  for(const state of ["paused","error"]){
    assert.equal(isNativePreviewTerminal(state),true);
    assert.equal(nativePreviewProgress({state,delivered:false,hasRoot:false,retryReady:true,startupProgress:90}),0);
  }
  assert.equal(isNativePreviewTerminal("ready"),false);
  assert.equal(nativePreviewProgress({state:"ready",delivered:true,hasRoot:true,retryReady:false}),100);
  assert.equal(nativePreviewProgress({state:"ready",delivered:false,hasRoot:true,retryReady:false}),90);
  assert.equal(nativePreviewProgress({state:"ready",delivered:false,hasRoot:true,retryReady:true}),0);
});
test("native preview refuses to mount the editor's own origin",()=>{
  const src="https://p-abc-1234567890.pages.dev/";
  assert.equal(isTrustedDevelopmentPreviewRoot(src,"https://build.zoeskoul.com"),true);
  assert.equal(isTrustedDevelopmentPreviewRoot(src,new URL(src).origin),false);
  assert.equal(isTrustedDevelopmentPreviewRoot("javascript:alert(1)"),false);
});
