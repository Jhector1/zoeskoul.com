import { prisma } from "@zoeskoul/db";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
const url = new URL(process.env.DATABASE_URL);
assert.equal(url.host, "127.0.0.2:5432");
assert.equal(url.username, "labroot");
assert.equal(url.pathname, "/zoeskoul");
assert.equal(url.search, "");
const [row] = await prisma.$queryRaw`SELECT current_setting('data_directory') AS dir`;
assert.equal(row.dir, "/private/tmp/zoe22c/lab/data");
const tenantId = randomUUID(),
  other = randomUUID(),
  projectId = randomUUID(),
  deploymentId = randomUUID(),
  storeId = randomUUID(),
  connectionId = randomUUID(),
  orderId = randomUUID();
await prisma.user.createMany({ data: [{ id: tenantId }, { id: other }] });
const cp = await prisma.codeProject.create({
  data: { ownerId: tenantId, title: "Isolated fixture", language: "js", workspace: {} },
});
await prisma.buildProject.create({ data: { id: projectId, codeProjectId: cp.id } });
await prisma.buildDeployment.create({
  data: {
    id: deploymentId,
    sourceVersion: 1,
    buildProjectId: projectId,
    environment: "production",
    kind: "fixture",
    provider: "fixture",
    status: "ready",
  },
});
await prisma.buildHostedActivation.create({ data: { buildProjectId: projectId, deploymentId } });
await prisma.commerceStore.create({ data: { id: storeId, buildProjectId: projectId, status: "active" } });
await prisma.commerceOrder.create({
  data: {
    id: orderId,
    storeId,
    subtotalMinor: 1000,
    totalMinor: 1000,
    currency: "USD",
    paymentProvider: "payment",
    paymentEnvironment: "live",
  },
});
console.log(JSON.stringify({ tenantId, other, projectId, deploymentId, storeId, connectionId, orderId }));
await prisma.$disconnect();
