import { readFileSync, statSync } from "node:fs";
import { prisma } from "@zoeskoul/db";
import { plan, reconcile } from "../src/merchant/history";
import { check } from "../src/security";
function read(path: string) {
  const info = statSync(path);
  check(info.isFile() && (info.mode & 0o077) === 0 && info.size <= 32 * 1024 * 1024);
  return readFileSync(path, "utf8");
}
async function main() {
  const [map, file, op, digest, ...rest] = process.argv.slice(2);
  check(!rest.length && (op === undefined || (op === "--apply-archive" && /^[a-f0-9]{64}$/.test(digest))));
  const batch = plan(
    read(file)
      .trim()
      .split("\n")
      .map((row) => JSON.parse(row)),
    JSON.parse(read(map)),
  );
  const result = batch.conflicts.length ? { conflicts: batch.conflicts } : await reconcile(batch, digest);
  console.log(JSON.stringify({ ...result, rows: batch.entries.map(({ kind, digest }) => ({ kind, digest })) }));
  if (result.conflicts.length) process.exitCode = 1;
}
main()
  .catch(() => {
    console.error("History reconciliation refused");
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
