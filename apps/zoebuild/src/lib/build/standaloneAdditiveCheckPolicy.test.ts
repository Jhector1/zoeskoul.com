import {describe,expect,it} from "vitest";
import {compileAdditiveMigrationSql} from "./standaloneAdditiveMigrationPolicy";
describe("additive integrity constraints",()=>{
 it("allows named CHECK constraints on new tables with comparison and IN",()=>{
  expect(compileAdditiveMigrationSql(`CREATE TABLE "OrderLine" ("qty" INTEGER NOT NULL, "received" INTEGER NOT NULL, "status" TEXT NOT NULL, CONSTRAINT "qty_check" CHECK ("qty" > 0), CONSTRAINT "receipt_check" CHECK ("received" >= 0 AND "received" <= "qty"), CONSTRAINT "status_check" CHECK ("status" IN ('DRAFT', 'ORDERED')));`)).toEqual([`CREATE TABLE "public"."OrderLine" ("qty" INTEGER NOT NULL, "received" INTEGER NOT NULL, "status" TEXT NOT NULL, CONSTRAINT "qty_check" CHECK ("qty" > 0), CONSTRAINT "receipt_check" CHECK ("received" >= 0 AND "received" <= "qty"), CONSTRAINT "status_check" CHECK ("status" IN ('DRAFT', 'ORDERED')));`]);
 });
 it("preserves grouped boolean expressions and null checks",()=>{
  expect(compileAdditiveMigrationSql(`CREATE TABLE "X" ("n" INTEGER, CONSTRAINT "x_check" CHECK (("n" >= -1 AND "n" <> 5) OR "n" IS NULL));`)).toEqual([`CREATE TABLE "public"."X" ("n" INTEGER, CONSTRAINT "x_check" CHECK (("n" >= -1 AND "n" <> 5) OR "n" IS NULL));`]);
 });
 it.each(['"n" > evil()', '"n" IN (SELECT "id" FROM "User")','"n" > "public"."X"','"n" > CURRENT_TIMESTAMP','"n" > 0); DROP TABLE "User"; --','"n" > 0::INTEGER','"n" > 0 OR TRUE'])("rejects unrecognized expressions: %s",expression=>{
  expect(()=>compileAdditiveMigrationSql(`CREATE TABLE "X" ("n" INTEGER, CONSTRAINT "x_check" CHECK (${expression}));`)).toThrow("APP_DATABASE_ADDITIVE_MIGRATION_UNSUPPORTED");
 });
 it("does not introduce constraints on existing tables",()=>{
  expect(()=>compileAdditiveMigrationSql('ALTER TABLE "Product" ADD CONSTRAINT "qty_check" CHECK ("qty" > 0);')).toThrow("APP_DATABASE_ADDITIVE_MIGRATION_UNSUPPORTED");
 });
});
