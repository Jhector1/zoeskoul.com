import { AsyncLocalStorage } from "node:async_hooks";

// The payment dispatcher enters this scope only AFTER authenticated service
// admission (HMAC, generation, method/path/body, freshness and nonce checks).
// null is an explicit anonymous delegation; undefined is outside the scope.
const context = new AsyncLocalStorage<{ userId: string | null; active: boolean }>();

export function paymentWebIdentity(): string | null | undefined {
  const state = context.getStore();
  return state ? (state.active ? state.userId : null) : undefined;
}

export async function withPaymentWebIdentity<T>(userId: string | null, work: () => Promise<T>): Promise<T> {
  if (userId !== null && !/^[A-Za-z0-9_-]{3,191}$/.test(userId)) throw Error("PAYMENT_WEB_IDENTITY");
  if (context.getStore()) throw Error("PAYMENT_WEB_IDENTITY_NESTED");
  const state = {userId, active:true};
  try { return await context.run(state, work); }
  finally { state.active = false; }
}
