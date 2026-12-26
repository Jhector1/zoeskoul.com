import "server-only";
import {projectTutoringMinuteBalance,sameCreditEventFields} from "./creditLedgerCore";
import {runSerializableCreditTransaction} from "./creditTransactionCore";

export type TutoringCreditGrantKind =
  | "purchase_grant"
  | "admin_grant"
  | "plan_grant";

export type LedgerRecord = {
  id: string;
  userId: string;
  kind: string;
  availableMinutesDelta: number;
  reservedMinutesDelta: number;
  purchaseId: string | null;
  requestId: string | null;
  bookingId: string | null;
  idempotencyKey: string;
};

export type TutoringGrantTx = {
  tutoringCreditLedgerEntry: {
    findUnique(args: unknown): Promise<LedgerRecord | null>;
    aggregate(args: unknown): Promise<{
      _sum: {
        availableMinutesDelta: number | null;
        reservedMinutesDelta: number | null;
      };
    }>;
    create(args: unknown): Promise<LedgerRecord>;
  };
  tutoringCreditRefund?: {
    aggregate(args: unknown): Promise<{
      _sum: {
        minutes: number | null;
      };
    }>;
  };
};
export type TutoringGrantDb = { $transaction<T>(fn:(tx:TutoringGrantTx)=>Promise<T>, options:{isolationLevel:"Serializable"}):Promise<T> };

export type TutoringCreditBalance = {
  availableMinutes: number;
  reservedMinutes: number;
  totalMinutes: number;
};

export class TutoringCommercialInvariantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TutoringCommercialInvariantError";
  }
}

export function assertPositiveWholeMinutes(minutes: number): void {
  if (!Number.isInteger(minutes) || minutes <= 0) {
    throw new TutoringCommercialInvariantError(
      "Tutoring minutes must be a positive whole number.",
    );
  }
}

export async function balanceWith(
  tx: TutoringGrantTx,
  userId: string,
): Promise<TutoringCreditBalance> {
  const [
    result,
    pendingRefunds,
  ] = await Promise.all([
    tx.tutoringCreditLedgerEntry.aggregate({
      where: { userId },
      _sum: {
        availableMinutesDelta: true,
        reservedMinutesDelta: true,
      },
    }),
    tx.tutoringCreditRefund
      ? tx.tutoringCreditRefund.aggregate({
          where: {
            userId,
            status: {
              in: [
                "pending",
                "requires_action",
              ],
            },
          },
          _sum: {
            minutes: true,
          },
        })
      : Promise.resolve({
          _sum: {
            minutes: 0,
          },
        }),
  ]);

  try {
    return projectTutoringMinuteBalance({
      availableMinutesDelta: result._sum.availableMinutesDelta,
      reservedMinutesDelta: result._sum.reservedMinutesDelta,
      heldRefundMinutes: pendingRefunds._sum.minutes,
    });
  } catch {
    // Preserve this domain's existing error type for application callers.
    throw new TutoringCommercialInvariantError(
      "Invalid tutoring credit balance or pending tutoring refunds.",
    );
  }
}

export function assertIdempotencyMatch(
  existing: LedgerRecord,
  expected: {
    userId: string;
    kind: string;
    availableMinutesDelta: number;
    reservedMinutesDelta: number;
    purchaseId?: string | null;
    requestId?: string | null;
    bookingId?: string | null;
  },
): void {
  const keys = ["userId", "kind", "availableMinutesDelta", "reservedMinutesDelta",
    "purchaseId", "requestId", "bookingId"] as const;
  if (!sameCreditEventFields(existing, expected, keys)) {
    throw new TutoringCommercialInvariantError(
      `Tutoring ledger idempotency key ${existing.idempotencyKey} was reused for a different operation.`,
    );
  }
}

export async function grantTutoringMinutes(
  args: {
    userId: string;
    minutes: number;
    kind: TutoringCreditGrantKind;
    idempotencyKey: string;
    purchaseId?: string | null;
    meta?: unknown;
  },
  db: TutoringGrantDb,
): Promise<{ entry: LedgerRecord; balance: TutoringCreditBalance }> {
  assertPositiveWholeMinutes(args.minutes);
  if (!args.idempotencyKey.trim()) {
    throw new TutoringCommercialInvariantError(
      "Tutoring credit grants require an idempotency key.",
    );
  }

  return runSerializableCreditTransaction<TutoringGrantTx, { entry: LedgerRecord; balance: TutoringCreditBalance }>(db, async (tx) => {
    const existing = await tx.tutoringCreditLedgerEntry.findUnique({
      where: { idempotencyKey: args.idempotencyKey },
    });

    if (existing) {
      assertIdempotencyMatch(existing, {
        userId: args.userId,
        kind: args.kind,
        availableMinutesDelta: args.minutes,
        reservedMinutesDelta: 0,
        purchaseId: args.purchaseId,
      });
      return {
        entry: existing,
        balance: await balanceWith(tx, args.userId),
      };
    }

    const entry = await tx.tutoringCreditLedgerEntry.create({
      data: {
        userId: args.userId,
        kind: args.kind,
        availableMinutesDelta: args.minutes,
        reservedMinutesDelta: 0,
        purchaseId: args.purchaseId ?? null,
        idempotencyKey: args.idempotencyKey,
        meta: args.meta ?? undefined,
      },
    });

    return {
      entry,
      balance: await balanceWith(tx, args.userId),
    };
  });
}
