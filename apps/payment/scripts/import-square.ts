import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { importSquare } from "../src/merchant/import";
import { prisma } from "@zoeskoul/db";

async function run() {
  const mapping = JSON.parse(readFileSync(process.argv[2], "utf8"));
  const apply = process.argv[3] === "--apply-inactive";
  const counts = { unchanged: 0, eligible: 0, imported: 0, conflicts: 0 };
  let line = 0;
  for await (const input of createInterface({ input: process.stdin })) {
    line++;
    try {
      counts[await importSquare(JSON.parse(input), mapping, apply)]++;
    } catch {
      counts.conflicts++;
      console.error("Blocked source row", line);
    }
  }
  console.log(counts);
  if (counts.conflicts) process.exitCode = 1;
}
run()
  .catch(() => {
    console.error("Import refused");
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
