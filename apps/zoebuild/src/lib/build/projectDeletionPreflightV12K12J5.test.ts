import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
const service=readFileSync(new URL("./deleteOwnedBuildProject.ts",import.meta.url),"utf8");
const command=readFileSync(new URL("./projectDeletionCommand.ts",import.meta.url),"utf8");
const route=readFileSync(new URL("../../app/api/build/projects/[buildProjectId]/route.ts",import.meta.url),"utf8");
const retirement=readFileSync(new URL("./reactPreviewFlyProvision.ts",import.meta.url),"utf8");
describe("safe durable deletion preflight and diagnostics",()=>{
 it("checks safety before archiving, journaling and revoking remote admission",()=>{
   const start=command.indexOf("export async function requestOwnedProjectDeletion");
   const steps=["await assessOwnedBuildProjectDeletion", "await tx.codeProject.updateMany", "await tx.buildProject.updateMany", "await tx.buildRun.create", "await requestFlyOriginRetirementInTransaction"].map(x=>command.indexOf(x,start));
   expect(steps[0]).toBeGreaterThan(start);for(let i=1;i<steps.length;i++)expect(steps[i]).toBeGreaterThan(steps[i-1]);
   expect(retirement).toContain("config.leaseUntil");expect(retirement).toContain('data:{status:"deleting"');
 });
 it("checks again before drain and before finalizing, with no premature barrier release",()=>{
   const start=command.indexOf("export async function advanceOwnedProjectDeletion");
   const steps=["await assessOwnedBuildProjectDeletion", "await port.drain", "await port.reclaimThumbnail", "await finalizeOwnedBuildProjectDeletion"].map(x=>command.indexOf(x,start));
   expect(steps[0]).toBeGreaterThan(start);for(let i=1;i<steps.length;i++)expect(steps[i]).toBeGreaterThan(steps[i-1]);
   expect(command).toContain("deletionOperationId:cmd.operationId");expect(command).not.toContain("releaseTrustedReactProjectPreviewDrainAtRunner");
 });
 it("uses Serializable admission and finalization and preserves financial records",()=>{
   expect(command.match(/isolationLevel:"Serializable"/g)?.length).toBeGreaterThanOrEqual(3);
   expect(service).toContain("await assessOwnedBuildProjectDeletion(tx,input,{deletionRunId})");
   expect(service).toContain("codeProject.deleteMany");expect(service).not.toContain("aiCreditLedger.delete");
 });
 it("reports bounded blockers and worker errors",()=>{
   for(const code of ["BUILD_DELETE_ORDERS_PRESENT","BUILD_DELETE_EXTERNAL_CONNECTIONS","BUILD_DELETE_EXTERNAL_RESOURCES","BUILD_DELETE_ACTIVE_WORK","BUILD_DELETE_PREFLIGHT_UNAVAILABLE"])expect(route).toContain(code);
   for(const code of ["BUILD_DELETE_RUNNER_UNAVAILABLE","BUILD_DELETE_DATABASE_UNAVAILABLE","BUILD_DELETE_STORAGE_UNAVAILABLE"])expect(command).toContain(code);
   expect(route).not.toContain("drainTrustedReactProjectPreviewsAtRunner");
 });
});
