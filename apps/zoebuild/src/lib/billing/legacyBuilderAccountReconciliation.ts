import { withAuthority } from "@zoeskoul/platform-server/payment/admission";
import { reconcileLegacyBuilderAccount as repair } from "../../../../payment/canonical/zoebuild/operations/legacyBuilderAccountReconciliation";
export function reconcileLegacyBuilderAccount(userId: string) {
  return withAuthority("platform", "legacy", () => repair(userId));
}
