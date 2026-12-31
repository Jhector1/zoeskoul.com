/** Shared resource-capacity arithmetic. Inputs must come from authenticated,
 * server-owned policy, grants and metering. This is NOT a reservation writer,
 * authorization decision, infrastructure admission or payment verifier. */
export type ResourceQuantity = bigint;
export type ResourceCapacityState = "normal" | "approaching" | "almost_full" | "reached" | "over_limit";
export type ResourceWarningPolicy = Readonly<{ approachingBps: number; almostFullBps: number }>;
export const DEFAULT_RESOURCE_WARNINGS: ResourceWarningPolicy = Object.freeze({approachingBps:7500,almostFullBps:9000});

export type ResourceCapacityInput = Readonly<{
  included: ResourceQuantity;
  /** Sum of currently active, verified add-ons for this exact resource/unit. */
  purchased: ResourceQuantity;
  used: ResourceQuantity;
  reserved: ResourceQuantity;
  warnings?: ResourceWarningPolicy;
}>;

function quantity(value: bigint): bigint {
  if (typeof value !== "bigint" || value < 0n) throw new Error("INVALID_RESOURCE_QUANTITY");
  return value;
}

export function evaluateResourceCapacity(input: ResourceCapacityInput) {
  const included=quantity(input.included), purchased=quantity(input.purchased);
  const used=quantity(input.used), reserved=quantity(input.reserved);
  const warnings=input.warnings??DEFAULT_RESOURCE_WARNINGS;
  if(!Number.isInteger(warnings.approachingBps)||!Number.isInteger(warnings.almostFullBps)||
    warnings.approachingBps<=0||warnings.almostFullBps<=warnings.approachingBps||warnings.almostFullBps>=10000)
    throw new Error("INVALID_RESOURCE_WARNING_POLICY");
  const limit=included+purchased, committed=used+reserved;
  const remaining=limit>committed?limit-committed:0n;
  const excess=committed>limit?committed-limit:0n;
  const state:ResourceCapacityState=committed>limit?"over_limit":committed===limit?"reached":
    committed*10000n>=limit*BigInt(warnings.almostFullBps)?"almost_full":
    committed*10000n>=limit*BigInt(warnings.approachingBps)?"approaching":"normal";
  return {included,purchased,used,reserved,limit,committed,remaining,excess,state};
}

/** Only the quota gate: callers must independently authorize the operation and
 * enforce host capacity. Positive growth MUST be checked under the account lock in an atomic
 * durable reservation transaction or an exact database-only commit transaction. A zero-growth operation is not a guarantee
 * that physical disk, compute or another resource has capacity. */
export function evaluateResourceGrowth(input:ResourceCapacityInput, additional:ResourceQuantity) {
  const requested=quantity(additional);
  const capacity=evaluateResourceCapacity(input);
  return {allowed:requested<=capacity.remaining, requested,
    shortfall:requested>capacity.remaining?requested-capacity.remaining:0n,
    capacity};
}

/** BigInt-safe transport. No unsafe JS number conversions or rounding at gates. */
export function projectResourceCapacity(input:ResourceCapacityInput) {
  const c=evaluateResourceCapacity(input);
  return {included:c.included.toString(),purchased:c.purchased.toString(),used:c.used.toString(),
    reserved:c.reserved.toString(),limit:c.limit.toString(),committed:c.committed.toString(),
    remaining:c.remaining.toString(),excess:c.excess.toString(),state:c.state};
}
