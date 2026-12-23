import assert from "node:assert/strict";
import {it} from "vitest";
import {BuildMediaR2Error} from "@zoeskoul/build-application";
import {MediaHttpError} from "./privateMediaTransport";
import {ManagedReplacementReadUnavailable,readForManagedReplacement} from "./managedImageReplacementReadRecovery";
import {IMAGE_REPLACEMENT_PROVIDER,parseImageReplacementRecord,nextImageReplacementReadRecovery} from "./managedImageReplacementCommand";
const fail=(error:unknown)=>async()=>{throw error;};
it("classifies only temporary read and budget errors, without retrying inside the read",async()=>{
 for(const error of [new BuildMediaR2Error("BUILD_MEDIA_R2_NETWORK_UNAVAILABLE"),...([408,429,500,502,503,504].map(status=>new BuildMediaR2Error("BUILD_MEDIA_R2_READ_FAILED",status))),new MediaHttpError(503,"BUILD_MEDIA_RATE_LIMIT_UNAVAILABLE"),new MediaHttpError(429,"BUILD_MEDIA_RATE_LIMITED")]){
  let calls=0;await assert.rejects(readForManagedReplacement(async()=>{calls++;throw error;}),ManagedReplacementReadUnavailable);assert.equal(calls,1);
 }
 assert.equal(await readForManagedReplacement(async()=>null),null);
 for(const error of [new BuildMediaR2Error("BUILD_MEDIA_R2_READ_FAILED",403),new BuildMediaR2Error("BUILD_MEDIA_R2_READ_FAILED",404),new BuildMediaR2Error("BUILD_MEDIA_R2_READ_TOO_LARGE"),new BuildMediaR2Error("BUILD_MEDIA_R2_WRITE_FAILED",503),new MediaHttpError(403,"BUILD_FORBIDDEN"),Error("MANAGED_BINARY_OBJECT_INTEGRITY_FAILURE")]){
  await assert.rejects(readForManagedReplacement(fail(error)),actual=>actual===error);
 }
});
it("accepts legacy journal records and validates the persisted bounded retry shape",()=>{
 const record={operationId:"12345678-1234-4234-8234-123456789abc",baseVersion:5,sourceAssetId:`asset_${"a".repeat(32)}`,replacementAssetId:`asset_${"b".repeat(32)}`,kind:IMAGE_REPLACEMENT_PROVIDER,ownerId:"owner_test",sourceSha256:"a".repeat(64),replacementSha256:"b".repeat(64),sourceUpdatedAt:"2026-12-23T00:00:00.000Z",replacementUpdatedAt:"2026-12-23T00:00:00.000Z",attemptId:null};
 assert.deepEqual(parseImageReplacementRecord(record),record);
 const now=1_800_000_000_000,first=nextImageReplacementReadRecovery(undefined,now);assert.ok(first);
 assert.deepEqual(parseImageReplacementRecord({...record,readRecovery:first}),{...record,readRecovery:first});
 for(const bad of [{...first,retries:3},{...first,nextEligibleAt:first.deadlineAt},{...first,deadlineAt:first.deadlineAt+1_000_000},{...first,extra:true},null])assert.equal(parseImageReplacementRecord({...record,readRecovery:bad}),null);
 assert.equal(nextImageReplacementReadRecovery(first,first.deadlineAt),null);
});
