import {describe,expect,it} from "vitest";
import {createHash} from "node:crypto";
import {compileAdditiveMigrationSql,compilePendingAdditiveMigrations} from "./standaloneAdditiveMigrationPolicy";
const sql=`-- CreateTable
CREATE TABLE "Supplier" ("id" TEXT NOT NULL, "name" TEXT NOT NULL, CONSTRAINT "Supplier_pkey" PRIMARY KEY ("id"));
ALTER TABLE "Product" ADD COLUMN "supplierName" TEXT;
CREATE UNIQUE INDEX "Supplier_name_key" ON "Supplier"("name");`;
describe("V1 trusted additive migration SQL",()=>{
 it("compiles normal Prisma additive table, column and index operations",()=>{
  expect(compileAdditiveMigrationSql(sql)).toEqual(['CREATE TABLE "public"."Supplier" ("id" TEXT NOT NULL, "name" TEXT NOT NULL, CONSTRAINT "Supplier_pkey" PRIMARY KEY ("id"));','ALTER TABLE ONLY "public"."Product" ADD COLUMN "supplierName" TEXT;','CREATE UNIQUE INDEX "Supplier_name_key" ON "public"."Supplier" ("name");']);
 });
 it("supports ordinary Prisma relations and multiple additive columns",()=>{expect(compileAdditiveMigrationSql('CREATE TABLE "Supplier" ("id" SERIAL NOT NULL, CONSTRAINT "Supplier_pkey" PRIMARY KEY ("id")); ALTER TABLE "Product" ADD COLUMN "supplierId" INTEGER, ADD COLUMN "note" TEXT; ALTER TABLE "Product" ADD CONSTRAINT "Product_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE SET NULL ON UPDATE CASCADE;')).toHaveLength(3);});
 it("preserves escaped literals and permits semicolons inside values",()=>{expect(compileAdditiveMigrationSql(`ALTER TABLE "Product" ADD COLUMN "note" TEXT DEFAULT 'it''s; fine';`)).toEqual([`ALTER TABLE ONLY "public"."Product" ADD COLUMN "note" TEXT DEFAULT 'it''s; fine';`]);});
 it.each(['DROP TABLE "Product";','ALTER TABLE "Product" DROP COLUMN "name";','ALTER TABLE "Product" ALTER COLUMN "name" TYPE TEXT;','DELETE FROM "Product";','UPDATE "Product" SET "quantity"=0;','TRUNCATE "Product";','CREATE TABLE "x" AS SELECT * FROM "Product";','ALTER TABLE "Product" ADD COLUMN "x" TEXT DEFAULT current_user;','ALTER TABLE "Product" ADD COLUMN "x" TEXT DEFAULT evil();','ALTER TABLE "Product" ADD COLUMN "x" TEXT; COMMIT;','ALTER TABLE "other"."Product" ADD COLUMN "x" TEXT;','ALTER TABLE "_prisma_migrations" ADD COLUMN "x" TEXT;','CREATE INDEX "x" ON "Product"(evil("name"));','/* nested /* comment */ */ CREATE TABLE "x"("id" TEXT);','CREATE TABLE "x" ("id" TEXT); -- x\nDROP TABLE "Product";','CREATE TABLE "x" ("id" TEXT DEFAULT $$bad$$);','CREATE TABLE "x" ("id" TEXT DEFAULT E\'bad\');','CREATE TABLE "x" ("id" TEXT) INHERITS ("Product");','CREATE TABLE "x" ("id" TEXT)'])('rejects unsupported or destructive SQL: %s',bad=>{expect(()=>compileAdditiveMigrationSql(bad)).toThrow('APP_DATABASE_ADDITIVE_MIGRATION_UNSUPPORTED');});
 it("binds pending SQL to the exact history checksum and excludes already-applied SQL",()=>{
  const baseline=[{name:'20260101_initial',checksum:'a'.repeat(64)}],next={name:'20260102_add',checksum:createHash('sha256').update(sql).digest('hex')},files=[{path:'prisma/migrations/20260102_add/migration.sql',content:sql}];
  expect(compilePendingAdditiveMigrations(files,baseline,[...baseline,next])).toEqual([{...next,statements:compileAdditiveMigrationSql(sql)}]);
  expect(compilePendingAdditiveMigrations([],baseline,baseline)).toEqual([]);
  expect(()=>compilePendingAdditiveMigrations([{...files[0]!,content:sql+' '}],baseline,[...baseline,next])).toThrow();
  expect(()=>compilePendingAdditiveMigrations(files,baseline,[next])).toThrow();
  expect(()=>compilePendingAdditiveMigrations([...files,...files],baseline,[...baseline,next])).toThrow();
 });
});
