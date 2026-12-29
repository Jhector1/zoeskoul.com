import { CommerceInvariantError } from "./commerce-invariants";
import {
  assertRefundMatchesPayment, summarizeVerifiedRefunds,
  type RefundJournalEntry, type RefundPaymentScope,
} from "./partial-refund-policy";

function conflict(message: string): never {
  throw new CommerceInvariantError("REFUND_JOURNAL_CONFLICT", message);
}

/** Validate an authoritative, COMPLETE provider refund snapshot against persisted history.
 * This is a pure policy: caller must first authenticate provider evidence, identify
 * the tenant/payment, retrieve all provider refunds, and enforce transaction isolation.
 * It neither reads provider APIs nor mutates the order, grants, or refund journal.
 */
export function assertMonotonicRefundJournal(
  scope: RefundPaymentScope,
  snapshot: readonly RefundJournalEntry[],
  recorded: readonly RefundJournalEntry[],
) {
  // Validates provider/payment ownership, currencies, statuses, refund IDs,
  // uniqueness, and full/partial/pending monetary obligations.
  const totals = summarizeVerifiedRefunds(scope, snapshot);
  if (recorded.length > snapshot.length) {
    conflict("Provider refund snapshot omits a recorded refund");
  }
  const incomingById = new Map(snapshot.map(row => [row.providerRefundId, row]));
  const seenRecorded = new Set<string>();
  for (const old of recorded) {
    assertRefundMatchesPayment(scope, old);
    if (seenRecorded.has(old.providerRefundId)) {
      conflict("Recorded refund ID is duplicated");
    }
    seenRecorded.add(old.providerRefundId);
    const next = incomingById.get(old.providerRefundId);
    if (!next ||
        old.amountMinor !== next.amountMinor ||
        old.currency !== next.currency ||
        old.providerChargeId !== next.providerChargeId ||
        old.providerAccount !== next.providerAccount ||
        old.provider !== next.provider ||
        (old.status === "SUCCEEDED" && next.status !== "SUCCEEDED") ||
        ((old.status === "FAILED" || old.status === "CANCELED") && old.status !== next.status)) {
      conflict("Refund history changed or provider snapshot regressed");
    }
  }
  return totals;
}
