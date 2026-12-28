import "server-only";
import { activate } from "../../../../payment/canonical/zoebuild/operations/freeAccount";
import { withAuthority } from "@zoeskoul/platform-server/payment/admission";
import { sendPayment } from "@zoeskoul/platform-server/payment";

import type { readBuilderFreeMonth } from "@zoeskoul/platform-server/ai-credits/ledger";
import { loadCurrentBuildAccessSnapshot } from "@/lib/build/currentBuildAccess";
import { loadBuildAccessSnapshot } from "@/lib/build/buildAccessSnapshot";
import type { BuildAccessSnapshot } from "@zoeskoul/build-application";
export type FreeChatPresentation = Awaited<ReturnType<typeof readBuilderFreeMonth>>;
/** Authenticated page-entry activation for eligible Free accounts.
 * The canonical ledger owns eligibility, owner/wallet locking, the UTC month
 * and storage. A missing paid grant alone is never Free eligibility.
 * Authenticated page rendering (including prefetch) may allocate once,
 * but never dispatches a provider request. Do not use on public pages. */
export async function loadOrActivateV1FreeAccount(userId: string): Promise<FreeChatPresentation | null> {
  const access = await loadCurrentBuildAccessSnapshot(undefined, { requireAuthority: true });
  return activateFromAccess(userId, access);
}
/** Trusted server-only login adapter. Call exclusively after the Web authority
 * has authenticated the newly exchanged builder session, never with a request
 * body or arbitrary client-supplied owner. Page entry remains the retry path. */
export async function activateV1FreeAccountForVerifiedLogin(userId: string): Promise<FreeChatPresentation | null> {
  if (!userId.trim()) return null;
  return activateFromAccess(userId, await loadBuildAccessSnapshot(userId));
}
async function activateFromAccess(
  userId: string,
  access: BuildAccessSnapshot,
): Promise<FreeChatPresentation | null> {
  if (access.userId !== userId || access.entitlements.length !== 0) return null;
  return withAuthority("platform", "product", async (owner) => {
    if (owner === "legacy") return activate(userId);
    const response = await sendPayment(
      "zoebuild",
      "/internal/platform/zoebuild/account/free",
      new Request("https://payment.invalid/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ userId }),
      }),
    );
    if (!response.ok) throw Error("V1_FREE_ACTIVATION_UNCONFIRMED");
    return response.json();
  });
}
