import "server-only";
import { randomUUID } from "node:crypto";
import { createPlatformAdapter, type PlatformAuthCreateUser } from "@zoeskoul/platform-auth";
import { prisma } from "../prisma";
import { currentSignupContext } from "../auth/signupContext";
import { isSignupProduct } from "@zoeskoul/app-config/signup-product";
import { sendWelcomeEmail } from "./welcomeEmail";

type CreateUser = PlatformAuthCreateUser;

/** Only actual account creation gets a welcome receipt. Existing accounts and
 * OAuth account linking never create one. Preserve PrismaAdapter's user semantics. */
export const createUserWithWelcome: CreateUser = async (data) => {
  const context = currentSignupContext();
  return prisma.$transaction(async tx => {
    // PrismaAdapter uses only tx.user.create for this method; other adapter
    // methods are not exposed on this transaction-local adapter instance.
    const user = await createPlatformAdapter(tx as unknown as Parameters<typeof createPlatformAdapter>[0]).createUser!(data);
    await tx.platformWelcomeDelivery.create({ data: { userId: user.id, ...context } });
    return user;
  });
};

/** Sign-in may safely recover a pending receipt after a process restart.
 * A dispatching/unknown outcome is NEVER automatically resent: without a
 * provider idempotency guarantee it may already have reached the mailbox. */
export async function dispatchPendingWelcome(userId: string): Promise<void> {
  const receipt = await prisma.platformWelcomeDelivery.findUnique({
    where: { userId },
    include: { user: { select: { email: true, name: true } } },
  });
  if (!receipt || receipt.state !== "pending" || !receipt.user.email || !isSignupProduct(receipt.product)) return;
  const claimedAt = new Date();
  const claimId = randomUUID();
  const where = { userId, state: "dispatching", claimId };
  const claimed = await prisma.platformWelcomeDelivery.updateMany({
    where: { userId, state: "pending" }, data: { state: "dispatching", claimedAt, claimId },
  });
  if (claimed.count !== 1) return;
  try {
    const result = await sendWelcomeEmail({ to: receipt.user.email, name: receipt.user.name, product: receipt.product, locale: receipt.locale, signal: AbortSignal.timeout(15_000) });
    if (!result.delivered && result.reason === "not_configured") {
      // Shared transport guarantees this outcome precedes any provider call.
      await prisma.platformWelcomeDelivery.updateMany({ where, data: { state: "pending", claimedAt: null, claimId: null } });
      return;
    }
    await prisma.platformWelcomeDelivery.updateMany({ where, data: result.delivered
      ? { state: "accepted", completedAt: new Date(), providerMessageId: result.messageId }
      : { state: "unknown", completedAt: new Date() } });
  } catch {
    // A failed final write leaves dispatching as an ambiguous, non-replayable
    // receipt. Do not try another provider request to resolve the uncertainty.
    await prisma.platformWelcomeDelivery.updateMany({ where, data: { state: "unknown", completedAt: new Date() } });
  }
}
