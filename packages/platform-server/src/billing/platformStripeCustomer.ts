/**
 * Canonical PLATFORM subscription customer lifecycle.
 * This module is provider-adapted: no Next.js, Prisma or Stripe SDK ownership.
 * Never use it for a generated storefront's merchant/customer records.
 */
import {createHash} from "node:crypto";

export type PlatformCustomerRecord = Readonly<{
  email: string | null;
  stripeCustomerId: string | null;
}>;

export type PlatformStripeCustomerDeps = Readonly<{
  findUser: (userId: string) => Promise<PlatformCustomerRecord | null>;
  compareAndSetCustomerId: (userId: string, expected: string | null, customerId: string) => Promise<boolean>;
  retrieveCustomer: (customerId: string) => Promise<unknown>;
  createCustomer: (userId: string, email: string | null, idempotencyKey:string) => Promise<Readonly<{ id: string }>>;
}>;

export function isMissingPlatformStripeCustomerError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: unknown; message?: unknown };
  return candidate.code === "resource_missing" ||
    (typeof candidate.message === "string" && candidate.message.includes("No such customer"));
}

function isDeletedCustomer(value: unknown): boolean {
  return value !== null && typeof value === "object" &&
    "deleted" in value && (value as { deleted: unknown }).deleted === true;
}

function normalizedUserId(raw: string): string {
  const userId = raw.trim();
  if (!userId) throw new Error("Platform billing requires an authenticated user ID.");
  return userId;
}

/**
 * Verify a stored platform customer before reusing it. Recovery happens only
 * for a proven deleted/missing Stripe customer, never network/auth failures.
 */
export function platformStripeCustomerCreateKey(userId:string,previous:string|null):string {
  return "platform-customer-v1:"+createHash("sha256").update(JSON.stringify([userId,previous])).digest("hex");
}
export async function getOrCreatePlatformStripeCustomerId(input: Readonly<{
  userId: string;
  deps: PlatformStripeCustomerDeps;
  allowReplacement?:boolean;
  provenMissingCustomerId?:string;
}>): Promise<string> {
  const userId = normalizedUserId(input.userId);
  const { deps } = input;
  // A competing subscription or top-up may have established the shared mapping.
  // Never overwrite its winner; re-read and verify it instead.
  for(let attempt=0;attempt<3;attempt++){
    const user=await deps.findUser(userId);
    if(!user)throw new Error("Platform billing user not found.");
    const previous=user.stripeCustomerId;
    if(previous){
      if(previous!==input.provenMissingCustomerId){
        try{const customer=await deps.retrieveCustomer(previous);if(!isDeletedCustomer(customer))return previous;}
        catch(error){if(!isMissingPlatformStripeCustomerError(error))throw error;}
      }
      if(input.allowReplacement===false)throw Error("PLATFORM_CUSTOMER_REPLACEMENT_REQUIRED");
    }
    // The same provider account, user and predecessor share an idempotency key.
    // Do not clear the old binding before the replacement is durably accepted.
    const created=await deps.createCustomer(userId,user.email,platformStripeCustomerCreateKey(userId,previous));
    if(!/^cus_[A-Za-z0-9_]+$/.test(created.id))throw Error("Stripe did not return a customer ID.");
    if(await deps.compareAndSetCustomerId(userId,previous,created.id))return created.id;
  }
  throw Error("PLATFORM_CUSTOMER_BINDING_CONFLICT");
}

/** Retry once only after Stripe confirms a missing `customer` parameter. */
export async function withValidPlatformStripeCustomer<T>(input: Readonly<{
  userId: string;
  deps: PlatformStripeCustomerDeps;
  operate: (customerId: string) => Promise<T>;
}>): Promise<T> {
  const userId = normalizedUserId(input.userId);
  const customerId = await getOrCreatePlatformStripeCustomerId({ userId, deps: input.deps });
  try {
    return await input.operate(customerId);
  } catch (error: unknown) {
    const param = error && typeof error === "object" && "param" in error
      ? (error as { param?: unknown }).param : undefined;
    if (!isMissingPlatformStripeCustomerError(error) || param !== "customer") throw error;
    const newCustomerId = await getOrCreatePlatformStripeCustomerId({userId,deps:input.deps,provenMissingCustomerId:customerId});
    return input.operate(newCustomerId);
  }
}
