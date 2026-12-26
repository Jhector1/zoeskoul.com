import {describe, expect, it} from "vitest";
import {readFileSync} from "node:fs";
import {join} from "node:path";
const source = (file:string) => readFileSync(join(import.meta.dirname,file),"utf8");

describe("AI4B4E2C durable storage admission source ownership",()=>{
 it("journals R2 object intent before the PUT and requires a real trusted decoder",()=>{
  const code=source("managedBinaryUploadJournal.ts");
  expect(code.indexOf("tx.buildManagedBinaryUploadIntent.create(")).toBeGreaterThan(-1);
  expect(code.indexOf("tx.buildManagedBinaryUploadIntent.create(")).toBeLessThan(code.indexOf("store.putIfAbsent("));
  expect(code).toContain("await input.inspectPng(bytes)");
  expect(code).toContain("await raster(bytes,request.mimeType)");
  expect(code).toContain("isManagedNativeRasterMime(request.mimeType) && input.inspectRaster");
  expect(code).toContain("request.mimeType !== \"image/png\"");
  expect(code).not.toContain("NEXT_PUBLIC_");
 });
 it("writes source CAS, history, private manifest, and uploads inside one transaction",()=>{
  const code=source("prismaManagedBinaryPort.ts");
  expect(code).toContain("client.$transaction(tx=>commitManagedBinaryRevisionInTransaction(tx,prepared,options),{isolationLevel:Prisma.TransactionIsolationLevel.Serializable})");
  const shared=code.slice(code.indexOf("export async function commitManagedBinaryRevisionInTransaction"),code.indexOf("export function createPrismaManagedBinaryPort"));
  expect(shared).not.toContain("$transaction(");
  expect(source("catalogSourceLifecycle.ts")).toContain("commitManagedBinaryRevisionInTransaction(tx,prepared,");
  expect(shared).toContain("tx.codeProject.updateMany(");
  expect(shared).toContain("tx.codeProjectRevision.create(");
  expect(shared).toContain("tx.buildManagedBinaryRevision.create(");
  expect(shared).toContain("tx.buildManagedBinaryUploadIntent.updateMany(");

 });
 it("does not modify existing live source or R2 media routes",()=>{
  const code=source("prismaManagedBinaryPort.ts")+source("managedBinaryUploadJournal.ts");
  expect(code).not.toContain("NextResponse");
  expect(code).not.toContain("export async function PATCH(");
  expect(code).not.toContain("export async function POST(");
 });
});

 it("reserves owner capacity and intent under ReadCommitted before object I/O",()=>{
  const code=source("managedBinaryUploadJournal.ts");
  expect(code).toContain("await requireOwner(tx)");
  expect(code.indexOf("await reserveManagedBinaryUpload(")).toBeGreaterThan(-1);
  expect(code.indexOf("await reserveManagedBinaryUpload(")).toBeLessThan(code.indexOf("tx.buildManagedBinaryUploadIntent.create("));
  expect(code.indexOf("Prisma.TransactionIsolationLevel.ReadCommitted")).toBeLessThan(code.indexOf("store.putIfAbsent("));
  expect(code.indexOf("await settleManagedBinaryUpload(")).toBeGreaterThan(code.indexOf("store.putIfAbsent("));
 });
 it("protects pending and committed objects from hard project deletion",()=>{
  const code=source("deleteOwnedBuildProject.ts");
  expect(code).toContain("tx.buildManagedBinaryRevision.count");
  expect(code).toContain("tx.buildManagedBinaryUploadIntent.count");
  expect(code).toContain("hasExternalResources: managedRevisions > 0 || managedIntents > 0");
 });
