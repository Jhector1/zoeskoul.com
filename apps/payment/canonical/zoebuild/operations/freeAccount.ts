import "server-only";
import { prisma } from "@zoeskoul/platform-server/prisma";
import {
  fundBuilderFreeMonth,
  readBuilderFreeMonth,
  reconcileEndedBuilderFunding,
} from "@zoeskoul/platform-server/ai-credits/ledger";
import { loadBuildAccessSnapshot } from "@/lib/build/buildAccessSnapshot";
import { reconcileLegacyBuilderAccount } from "@/lib/billing/legacyBuilderAccountReconciliation";
export async function activate(userId: string) {
  try {
    const input = { client: prisma, userId, now: new Date() };
    await reconcileLegacyBuilderAccount(userId).catch(() => {});
    const current = await readBuilderFreeMonth(input).catch(async (error) => {
      const code = error instanceof Error && "code" in error ? error.code : null;
      if (code !== "V1_FREE_FUNDING_CONFLICT" && code !== "V1_FREE_STORAGE_CONFLICT") throw error;
      await reconcileEndedBuilderFunding(input);
      return readBuilderFreeMonth(input);
    });
    if (current.kind === "active") return current;
    // Both concurrent page entries and a first chat can request this grant.
    // The canonical funding transaction locks the owner and is idempotent.
    await fundBuilderFreeMonth(input);
    const active = await readBuilderFreeMonth(input);
    if (active.kind !== "active") throw Error("V1_FREE_ACTIVATION_UNCONFIRMED");
    return active;
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : null;
    if (
      code === "V1_FREE_ELIGIBILITY_REQUIRED" ||
      code === "V1_FREE_FUNDING_CONFLICT" ||
      code === "V1_FREE_STORAGE_CONFLICT"
    )
      return null;
    throw error;
  }
}

// Private, generation-signed ZoeBuild login or authenticated page command.
export async function activateVerified(request: Request) {
  const { userId } = await request.json();
  if (typeof userId !== "string" || !/^[a-zA-Z0-9_-]{3,191}$/.test(userId))
    return new Response(null, { status: 400 });
  const access = await loadBuildAccessSnapshot(userId);
  if (access.userId !== userId || access.entitlements.length) return Response.json(null);
  return Response.json(await activate(userId));
}
