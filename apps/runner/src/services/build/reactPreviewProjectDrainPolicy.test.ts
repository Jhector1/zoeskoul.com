import { describe, expect, it, vi } from "vitest";
import { PreviewProjectDrainRegistry } from "./previewProjectDrainPolicy.js";

describe("runner project-scoped preview drain", () => {
  it("blocks drain during in-flight startup, then blocks new starts", () => {
    const registry = new PreviewProjectDrainRegistry();
    const finish = registry.beginStart("actor", "project");
    expect(() => registry.beginDrain("actor", "project")).toThrow("startup in progress");
    finish(); finish();
    const id = registry.beginDrain("actor", "project");
    expect(() => registry.beginStart("actor", "project")).toThrow("deletion in progress");
    expect(() => registry.beginDrain("actor", "project")).toThrow("already in progress");
    expect(registry.releaseDrain("actor", "project", "wrong-token")).toBe(false);
    expect(registry.releaseDrain("actor", "project", id)).toBe(true);
    registry.beginStart("actor", "project")();
  });
  it("cannot drain or release another owner's project", () => {
    const registry = new PreviewProjectDrainRegistry();
    const id = registry.beginDrain("alice", "project");
    registry.beginStart("bob", "project")();
    registry.beginStart("alice", "other-project")();
    expect(registry.releaseDrain("bob", "project", id)).toBe(false);
    expect(registry.releaseDrain("alice", "project", id)).toBe(true);
  });
  it("rejects empty identity and cannot double-decrement", () => {
    const registry = new PreviewProjectDrainRegistry();
    expect(() => registry.beginDrain("", "project")).toThrow("Forbidden");
    const release = registry.beginStart("owner", "project");
    release();release();
    const id = registry.beginDrain("owner", "project");
    expect(registry.releaseDrain("owner", "project", id)).toBe(true);
  });
});

const migrationIdentity={ownerKey:"u:"+"a".repeat(64),projectId:"project-dev",sourceVersion:2,attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:"b".repeat(64)};
describe("development migration drain",()=>{
 it("requires an idle startup gate and single exact execution claim",()=>{const r=new PreviewProjectDrainRegistry(),finish=r.beginStart(migrationIdentity.ownerKey,migrationIdentity.projectId);expect(()=>r.beginMigrationDrain(migrationIdentity)).toThrow();finish();const s=r.beginMigrationDrain(migrationIdentity);expect(r.migrationExecutionHeld(s)).toBe(false);expect(()=>r.claimMigrationExecution(s)).toThrow();r.markMigrationDrainReady(s);expect(()=>r.claimMigrationExecution({...s,snapshotSha256:"c".repeat(64)})).toThrow();r.claimMigrationExecution(s);expect(r.migrationExecutionHeld(s)).toBe(true);expect(()=>r.claimMigrationExecution(s)).toThrow();expect(r.migrationExecutionHeld({...s,sourceVersion:3})).toBe(false);});
 it("never expires or accepts a deletion-route release",()=>{const r=new PreviewProjectDrainRegistry();vi.useFakeTimers();try{const s=r.beginMigrationDrain(migrationIdentity);r.markMigrationDrainReady(s);r.claimMigrationExecution(s);vi.setSystemTime(Date.now()+2*PreviewProjectDrainRegistry.ttlMs);expect(()=>r.beginStart(s.ownerKey,s.projectId)).toThrow();expect(r.releaseDrain(s.ownerKey,s.projectId,s.drainId)).toBe(false);expect(r.migrationExecutionHeld(s)).toBe(true);expect(r.releaseCompletedMigrationDrain({...s,attemptId:"12345678-1234-4234-8234-123456789abd"})).toBe(false);expect(r.releaseCompletedMigrationDrain(s)).toBe(true);r.beginStart(s.ownerKey,s.projectId)();}finally{vi.useRealTimers();}});
 it("does not change the existing deletion TTL or unrelated project admission",()=>{const r=new PreviewProjectDrainRegistry();vi.useFakeTimers();try{r.beginDrain("other-owner","other-project");const s=r.beginMigrationDrain(migrationIdentity);r.beginStart(s.ownerKey,"different-project")();vi.setSystemTime(Date.now()+2*PreviewProjectDrainRegistry.ttlMs);r.beginStart("other-owner","other-project")();expect(()=>r.beginStart(s.ownerKey,s.projectId)).toThrow();}finally{vi.useRealTimers();}});
});

const deletionOperation="11111111-1111-4111-8111-111111111111";
const otherDeletionOperation="22222222-2222-4222-8222-222222222222";
describe("operation-bound deletion drain",()=>{
 it("replays only the exact owner/project/operation and never releases through the temporary route",()=>{
  const r=new PreviewProjectDrainRegistry();
  const id=r.beginDrain("owner","project",deletionOperation);
  expect(r.beginDrain("owner","project",deletionOperation)).toBe(id);
  expect(()=>r.beginDrain("owner","project",otherDeletionOperation)).toThrow("already in progress");
  expect(()=>r.beginDrain("owner","project")).toThrow("already in progress");
  expect(r.releaseDrain("owner","project",id)).toBe(false);
  expect(()=>r.beginStart("owner","project")).toThrow("in progress");
  expect(r.beginDrain("other-owner","project",deletionOperation)).not.toBe(id);
  expect(r.beginDrain("owner","other-project",deletionOperation)).not.toBe(id);
 });
 it("cannot borrow a temporary or persistent migration barrier",()=>{
  const r=new PreviewProjectDrainRegistry();
  const id=r.beginDrain("owner","project");
  expect(()=>r.beginDrain("owner","project",deletionOperation)).toThrow("already in progress");
  expect(r.releaseDrain("owner","project",id)).toBe(true);
  const m=r.beginMigrationDrain(migrationIdentity);
  expect(()=>r.beginDrain(m.ownerKey,m.projectId,deletionOperation)).toThrow("already in progress");
  expect(()=>r.beginDrain("owner","project","invalid")).toThrow("Invalid deletion operation");
 });
 it("renews its local fence on exact replay without changing the temporary TTL",()=>{
  vi.useFakeTimers();try{
   const r=new PreviewProjectDrainRegistry();const id=r.beginDrain("owner","project",deletionOperation);
   vi.setSystemTime(Date.now()+PreviewProjectDrainRegistry.ttlMs-1000);
   expect(r.beginDrain("owner","project",deletionOperation)).toBe(id);
   vi.setSystemTime(Date.now()+2000);
   expect(()=>r.beginStart("owner","project")).toThrow("in progress");
  }finally{vi.useRealTimers();}
 });
});
