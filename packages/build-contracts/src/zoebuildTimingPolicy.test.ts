import { test } from "vitest";
import assert from "node:assert/strict";
import { ZOEBUILD_TIMING as timing, ZOEBUILD_PREVIEW_RETENTION, ZOEBUILD_PREVIEW_CAPACITY, ZOEBUILD_MEDIA_LIMITS, assertZoeBuildTimingPolicy, zoeBuildGlobalPreviewImageLimit } from "./zoebuildResourcePolicy";

test("canonical preview timing validates and preserves the retention authority",()=>{
  assert.doesNotThrow(()=>assertZoeBuildTimingPolicy());
  assert.equal(ZOEBUILD_PREVIEW_RETENTION,timing.retention);
  assert.equal(timing.authorization.grantTouchThresholdMs+timing.authorization.grantTouchMarginMs,timing.authorization.grantIdleMs);
  assert.equal(timing.authorization.grantRenewMs+timing.authorization.grantRenewGraceMs,timing.authorization.grantIdleMs);
  assert.equal(timing.hmr.browserConnectMs,timing.hmr.relayConnectMs+timing.hmr.browserConnectGraceMs);
  assert.equal(timing.renderer.verificationHostBaseMs,timing.renderer.verificationBaseSeconds*1000+timing.renderer.verificationHostGraceMs);
});
test("invalid security, queue and renderer timing relationships fail closed",()=>{
  assert.throws(()=>assertZoeBuildTimingPolicy({...timing,hmr:{...timing.hmr,ticketTtlMs:1}}));
  assert.throws(()=>assertZoeBuildTimingPolicy({...timing,recovery:{...timing.recovery,capacityQueueTtlMs:100}}));
  assert.throws(()=>assertZoeBuildTimingPolicy({...timing,renderer:{...timing.renderer,verificationHostBaseMs:1}}));
  assert.throws(()=>assertZoeBuildTimingPolicy({...timing,authorization:{...timing.authorization,grantRenewMs:0}}));
  assert.throws(()=>assertZoeBuildTimingPolicy({...timing,authorization:{...timing.authorization,grantTouchThresholdMs:1}}));
  assert.throws(()=>assertZoeBuildTimingPolicy({...timing,startup:{...timing.startup,originProvisionPollMs:timing.startup.originProvisionDeadlineMs}}));
});
test("private HMR handshake, frame and heartbeat deadlines are ordered",()=>{
  const h=timing.hmr;
  assert.ok(h.privateHandshakeMs<h.relayConnectMs);
  assert.ok(h.privateIoPollMs<h.privateFrameAssemblyMs && h.privateFrameAssemblyMs<h.gatewayHeartbeatMs);
  assert.throws(()=>assertZoeBuildTimingPolicy({...timing,hmr:{...h,privateHandshakeMs:h.relayConnectMs}}));
  assert.throws(()=>assertZoeBuildTimingPolicy({...timing,hmr:{...h,privateFrameAssemblyMs:h.privateIoPollMs}}));
  assert.throws(()=>assertZoeBuildTimingPolicy({...timing,hmr:{...h,gatewayHeartbeatMs:h.maxConnectionMs}}));
});
test("thumbnail deadlines derive from the renderer and verified cleanup windows",()=>{
  const t=timing.thumbnail,v=timing.renderer;
  assert.equal(t.runnerRequestMs,v.thumbnailWindowMs+v.cleanupMs+t.runnerTransportGraceMs);
  assert.equal(t.webRequestMs,t.runnerRequestMs+t.webFinalizeGraceMs);
  assert.equal(t.browserRequestMs,t.webRequestMs+t.browserGraceMs);
  assert.equal(t.ingressIdleMs,t.webRequestMs+t.ingressReplyGraceMs);
  assert.ok(t.webRequestMs<t.ingressIdleMs&&t.ingressIdleMs<t.browserRequestMs);
  assert.throws(()=>assertZoeBuildTimingPolicy({...timing,thumbnail:{...t,ingressIdleMs:30_000}}));
  assert.throws(()=>assertZoeBuildTimingPolicy({...timing,thumbnail:{...t,ingressReplyGraceMs:t.browserGraceMs,ingressIdleMs:t.browserRequestMs}}));
  assert.throws(()=>assertZoeBuildTimingPolicy({...timing,thumbnail:{...t,runnerRequestMs:1}}));
  assert.throws(()=>assertZoeBuildTimingPolicy({...timing,renderer:{...v,cleanupMs:1}}));
});
test("image capacity is derived independently of runtime slots",()=>{
  assert.equal(zoeBuildGlobalPreviewImageLimit(ZOEBUILD_PREVIEW_CAPACITY.defaultPerOwner),4);
  assert.equal(zoeBuildGlobalPreviewImageLimit(5),10);
  for(const n of [0,-1,NaN,Infinity,1.5,Number.MAX_SAFE_INTEGER])assert.throws(()=>zoeBuildGlobalPreviewImageLimit(n));
});
test("native HTTP execution, reply and Web budgets are derived",()=>{
  const n=timing.nativeHttp;
  assert.equal(n.runnerMs,n.executionMs+n.replyGraceMs);
  assert.equal(n.webMs,n.runnerMs+n.webGraceMs);
  assert.throws(()=>assertZoeBuildTimingPolicy({...timing,nativeHttp:{...n,runnerMs:n.executionMs}}));
  assert.throws(()=>assertZoeBuildTimingPolicy({...timing,nativeHttp:{...n,socketIdleMs:n.executionMs}}));
});

test("executor image timing and effective preview image allowance remain bounded",()=>{
  assert.equal(zoeBuildGlobalPreviewImageLimit(Math.min(ZOEBUILD_PREVIEW_CAPACITY.defaultPerOwner,ZOEBUILD_PREVIEW_CAPACITY.defaultActorLimit)),4);
  assert.throws(()=>assertZoeBuildTimingPolicy({...timing,executorImages:{...timing.executorImages,inventorySeconds:0}}));
});

test("storage, database probe, private verification and replacement observer timing remain separate and derived",()=>{
  const {storage:s,databaseProbe:d,privateVerification:q,replacementRead:r}=timing;
  assert.equal(ZOEBUILD_MEDIA_LIMITS.sourceMediaDeadlineMs,s.sourceMediaDeadlineMs);
  assert.equal(d.workerMs,d.connectMs+d.queryMs+d.replyGraceMs);
  assert.equal(d.publicationWorkerMs,d.publicationConnectMs+d.queryMs+d.replyGraceMs);
  assert.equal(d.publicationAuthorityCheckMs,d.publicationAuthorityHttpMs+d.publicationAuthorityCheckGraceMs);
  assert.equal(r.serverRequestMs+r.transportGraceMs,r.requestMs);
  assert.throws(()=>assertZoeBuildTimingPolicy({...timing,storage:{...s,r2RequestMs:s.r2MaximumRequestMs+1}}));
  assert.throws(()=>assertZoeBuildTimingPolicy({...timing,databaseProbe:{...d,workerMs:1}}));
  assert.throws(()=>assertZoeBuildTimingPolicy({...timing,privateVerification:{...q,browserRequestMs:q.browserWorkerMaxMs+1}}));
  assert.throws(()=>assertZoeBuildTimingPolicy({...timing,replacementRead:{...r,serverRequestMs:r.requestMs}}));
});
