import { checkAccounts, checkPayment } from "../src/staging";

async function main() {
  const [service, id, ...rest] = process.argv.slice(2);
  if (rest.length) throw Error();
  if (service === "accounts" && !id) {
    console.log("Accounts staging database identity", checkAccounts(process.env));
    return;
  }
  if ((service !== "payment" && service !== "acceptance") || !id) throw Error();
  checkPayment(process.env, id);
  if (service === "acceptance") {
    const { validateRuntime, authority } = await import("../src/security");
    validateRuntime();
    const { isBuilderStagingBillingConfigured, assertBuilderStagingBillingDatabase } =
      await import("@zoeskoul/platform-server/billing/platformBuilderFreePolicy");
    if (!isBuilderStagingBillingConfigured(process.env)) throw Error();
    const { prisma } = await import("@zoeskoul/db");
    try {
      await assertBuilderStagingBillingDatabase(prisma, process.env);
      for (const domain of ["merchant", "platform"] as const) {
        await authority(domain);
        const row = await prisma.paymentAuthority.findUniqueOrThrow({ where: { domain } });
        if (String(row.generation) !== process.env["PAYMENT_" + domain.toUpperCase() + "_GENERATION"]) throw Error();
      }
      console.log("Staging test billing cluster, authority and generations verified");
    } finally {
      await prisma.$disconnect();
    }
  }
  console.log("Payment staging configuration accepted");
}
main().catch(() => {
  console.error("Staging check refused");
  process.exitCode = 1;
});
