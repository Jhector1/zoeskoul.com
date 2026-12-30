import { prisma } from "@zoeskoul/db";
import { paymentWork, check, mode } from "../src/security";
import { verifyStoreRefs } from "../src/merchant/storeVault";

async function main() {
  const operation = process.argv[2];
  check(process.argv.length === 3 && (operation === "verify" || operation === "adopt"));
  if (operation === "verify") check(!process.env.ZOEBUILD_SECRET_MASTER_KEY_B64);
  await paymentWork("merchant", async () => {
    const rows = await prisma.commerceProviderConnection.findMany({
      where: { provider: "stripe", environment: mode() },
      include: { store: { select: { buildProjectId: true } } },
      orderBy: { id: "asc" },
    });
    let verified = 0;
    for (const row of rows)
      verified += await verifyStoreRefs(row.store.buildProjectId, row.storeId, operation === "adopt");
    const after = await prisma.commerceProviderConnection.findMany({
      where: { provider: "stripe", environment: mode() },
      include: { store: { select: { buildProjectId: true } } },
      orderBy: { id: "asc" },
    });
    check(JSON.stringify(rows) === JSON.stringify(after));
    console.log(JSON.stringify({ operation, connections: rows.length, verified }));
  });
}
main()
  .catch(() => {
    console.error("STORE_CUSTODY_INCOMPLETE");
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
