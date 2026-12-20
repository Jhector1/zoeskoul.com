import {expect,test} from "vitest";
import {REGISTERED_FULLSTACK_MANIFEST} from "@zoeskoul/build-preparation";
import {hostedPublicationRequiresDatabase} from "./hostedPublicationArchitecture";

test("explicit database intent is never downgraded",()=>{
 expect(hostedPublicationRequiresDatabase(true,[])).toBe(true);
});
test("actual saved Prisma config, schema or migration selects the database lane",()=>{
 for(const path of ["prisma.config.ts","prisma/schema.prisma","prisma/migrations/initial/migration.sql"])
  expect(hostedPublicationRequiresDatabase(false,[{path,content:"saved"}])).toBe(true);
});
test("the registered full-stack manifest selects the isolated database lane",()=>{
 expect(hostedPublicationRequiresDatabase(false,[{path:"package.json",content:REGISTERED_FULLSTACK_MANIFEST}])).toBe(true);
});
test("ordinary frontend and unrelated filenames remain frontend",()=>{
 expect(hostedPublicationRequiresDatabase(false,[{path:"package.json",content:"{}"},{path:"src/prisma.ts",content:"source"},{path:"prisma-notes.md",content:"notes"}])).toBe(false);
});
