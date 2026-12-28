import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { prisma } from "../prisma";

export type Domain = "merchant" | "platform";
type Side = "payment" | "product" | "legacy";
type Owner = "legacy" | "payment" | "delegate";
const context = new AsyncLocalStorage<{ domain: Domain; owner: Owner; active: boolean }>();
export function generation(domain: Domain) {
  return process.env["PAYMENT_" + domain.toUpperCase() + "_GENERATION"] ?? "";
}
export function admitted(domain: Domain, owner?: Owner) {
  const current = context.getStore();
  return Boolean(current?.active && current.domain === domain && (!owner || current.owner === owner));
}
async function acquire(domain: Domain, side: Side, environment?: string) {
  const mode = process.env.PAYMENT_ENVIRONMENT ?? "";
  const flag = domain === "platform" ? process.env.PAYMENT_DELEGATION : process.env.PAYMENT_STORE_DELEGATION;
  const revision = generation(domain);
  if (
    (flag && flag !== "fenced") ||
    (flag && !revision) ||
    (side === "payment" && (!revision || flag)) ||
    (revision && ((environment && environment !== mode) || !/^[1-9][0-9]{0,9}$/.test(revision)))
  )
    throw Error("PAYMENT_CONFIG");
  const db = process.env.PAYMENT_DATABASE ?? "",
    cluster = process.env.PAYMENT_DB_SYSTEM_ID ?? "";
  const ticket = randomUUID();
  // Only a positive catalog result that both V18 tables are absent can run pre-schema.
  // Any connection error, inaccessible table or partially installed fence fails closed.
  if (!revision && side !== "payment") {
    const [layout] = await prisma.$queryRaw<{ original: boolean; fence: boolean }[]>`
      SELECT to_regclass('public."PaymentAuthority"') IS NOT NULL AS original,
             to_regclass('public."PaymentAdmission"') IS NOT NULL AS fence`;
    if (!layout.original && !layout.fence) return { owner: "legacy" as const };
    if (!layout.fence) {
      const existing = await prisma.paymentAuthority.findUnique({ where: { domain } });
      if (existing) throw Error("PAYMENT_UPGRADE_REQUIRED");
      return { owner: "legacy" as const };
    }
  }
  const [result] = await prisma.$queryRaw<{ owner: Owner }[]>`
    SELECT public.payment_enter(${domain},${ticket}::uuid,${side},${mode},${revision},${cluster},${db}) AS owner`;
  if (!result || !["legacy", "delegate", "payment"].includes(result.owner)) throw Error("PAYMENT_FENCED");
  return { owner: result.owner, ticket: result.owner === "delegate" ? undefined : ticket };
}

/** Release only after the handler completes. A crash leaves a ticket for operator review.
 * A frozen domain cannot be reassigned until all old tickets have been accounted for. */
export async function withAuthority<T>(
  domain: Domain,
  side: Side,
  work: (owner: Owner) => Promise<T>,
  environment?: string,
): Promise<T> {
  const existing = context.getStore();
  if (
    existing?.active &&
    existing.domain === domain &&
    existing.owner !== "delegate" &&
    (side === "legacy" || existing.owner === side)
  )
    return work(existing.owner);
  const { owner, ticket } = await acquire(domain, side, environment);
  const state = { domain, owner, active: true };
  const release = async () => {
    state.active = false;
    if (!ticket) return;
    const [result] = await prisma.$queryRaw<
      { released: boolean }[]
    >`SELECT public.payment_leave(${ticket}::uuid) AS released`;
    if (!result?.released) throw Error("PAYMENT_DRAIN_UNCONFIRMED");
  };
  let result: T;
  try {
    result = await context.run(state, () => work(owner));
  } catch (cause) {
    try {
      await release();
    } catch (drain) {
      throw new AggregateError([cause, drain], "PAYMENT_DRAIN_UNCONFIRMED", { cause: drain });
    }
    throw cause;
  }
  await release();
  return result;
}
