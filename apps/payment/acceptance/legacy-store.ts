import { prisma } from "@zoeskoul/db";
import { createBuildSecretStore } from "@zoeskoul/platform-server/security/buildSecretStore";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

async function seed() {
  const u = new URL(process.env.DATABASE_URL!);
  assert.equal(u.host, "127.0.0.2:5432");
  assert.equal(u.username, "labroot");
  assert.equal(u.pathname, "/zoeskoul");
  assert.equal(u.search, "");
  const [row] = await prisma.$queryRaw<{ dir: string }[]>`SELECT current_setting('data_directory') AS dir`;
  assert.equal(row.dir, "/private/tmp/zoe22c/lab/data");
  const { projectId: buildProjectId } = JSON.parse(process.env.V22_FIXTURE!);
  const legacy = createBuildSecretStore({ prisma });
  const put = async (value: Record<string, string>) =>
    (await legacy.put({ buildProjectId, value })).secretRef;
  const credentialsSecretRef = await put({ secretKey: "sk_live_" + randomBytes(24).toString("hex") });
  const webhookSecretRef = await put({ webhookSecret: "whsec_" + randomBytes(24).toString("hex") });
  console.log(JSON.stringify({ credentialsSecretRef, webhookSecretRef }));
}
seed().finally(() => prisma.$disconnect());
