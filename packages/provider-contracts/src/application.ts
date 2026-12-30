import { paymentVersion } from "./platform";
import type { CheckoutResult, PaymentNotification, PaymentTarget, PaymentMethod } from "./payment";

export type ApplicationScope = PaymentTarget &
  Readonly<{
    applicationId: string;
    tenantId: string;
    connectionId: string;
    environment: "live" | "test";
    generation: string;
  }>;
// One registry for interactive account operations. Renewals, disputes and
// refunds change funded access through the canonical event ledger only.
export const subscriptionOperations = {
  plans: "GET zoebuild/billing/plans",
  create: "POST zoebuild/billing/checkout",
  continue: "POST zoebuild/billing/checkout",
  verify: "GET zoebuild/billing/verification",
  status: "GET zoebuild/billing/status",
  review: "GET zoebuild/billing/plan-change/review",
  upgrade: "POST zoebuild/billing/plan-change/confirm",
  downgrade: "POST zoebuild/billing/plan-change/schedule",
  scheduled: "GET zoebuild/billing/plan-change/schedule",
  cancel: "POST zoebuild/billing/subscription/cancel",
  portal: "POST zoebuild/billing/portal",
  share: "GET zoebuild/billing/verification",
  revoke: "GET zoebuild/billing/verification",
  webCreate: "POST web/billing/checkout",
  webContinue: "GET web/billing/checkout/resume",
  webConfirm: "POST web/billing/confirm",
  webRelease: "POST web/billing/checkout/release",
  webStatus: "GET web/billing/status",
  webPortal: "POST web/billing/portal",
  webResume: "POST web/billing/subscription/resume",
} as const;
export type SubscriptionOperation = keyof typeof subscriptionOperations;
export type SubscriptionRequest = {
  operation: SubscriptionOperation;
  parameters: Record<string, string | number | boolean>;
};
export type SubscriptionEvent = {
  id: string;
  subscriber: string;
  version: number;
  product: string;
  status?: "pending"|"funded"|"restricted"|"ending"|"ended";
  funded: boolean;
  plan: string | null;
  revision: string | null;
  until: string | null;
};
export function subscriptionOrigin(scope: ApplicationScope, operation: SubscriptionOperation) {
  if (!Object.hasOwn(subscriptionOperations, operation)) throw Error("PAYMENT_OPERATION");
  const web = subscriptionOperations[operation].includes(" web/");
  return scope.environment === "live"
    ? web
      ? "https://zoeskoul.com"
      : "https://build.zoeskoul.com"
    : web
      ? "https://zoeskoul.test"
      : "https://zoebuild.test";
}
export type SubscriptionTransaction = {
  nonce: (nonce: string) => Promise<boolean>;
  // Lock the application's own pre-existing subscriber record in this transaction.
  version: (subscriber: string) => Promise<number>;
  apply: (event: SubscriptionEvent) => Promise<void>;
};
export async function fulfillSubscription(
  scope: ApplicationScope,
  key: string,
  raw: string,
  headers: Headers,
  commit: (run: (tx: SubscriptionTransaction) => Promise<void>) => Promise<void>,
  product = "builder_ai",
) {
  if (raw.length > 16384) throw Error("PAYMENT_BODY");
  const nonce = await verifyApplication("subscription", scope, raw, headers, key);
  const { scope: other, event: e } = JSON.parse(raw) as { scope: ApplicationScope; event: SubscriptionEvent };
  if (
    scopeId(other) !== scopeId(scope) ||
    e.product !== product || !/^[a-z][a-z0-9_]{2,63}$/.test(product) ||
    !Number.isSafeInteger(e.version) ||
    e.version < 1 ||
    typeof e.subscriber !== "string" ||
    !/^[a-f0-9]{64}$/.test(e.subscriber) ||
    e.id !== e.product + "_" + e.subscriber + "_" + e.version ||
    typeof e.funded !== "boolean" ||
    (e.funded
      ? !e.plan || !e.revision || !e.until || !(Date.parse(e.until) > Date.now())
      : e.plan !== null || e.revision !== null || e.until !== null)
  )
    throw Error("PAYMENT_SUBSCRIPTION_EVENT");
  let started = false,
    complete = false;
  await commit(async (tx) => {
    if (started) throw Error("PAYMENT_TRANSACTION");
    started = true;
    if (!(await tx.nonce(nonce))) throw Error("PAYMENT_REPLAY");
    const current = await tx.version(e.subscriber);
    if (!Number.isSafeInteger(current) || current < 0) throw Error("PAYMENT_SUBSCRIBER");
    if (current < e.version) await tx.apply(Object.freeze(e));
    complete = true;
  });
  if (!complete) throw Error("PAYMENT_TRANSACTION");
  return Response.json({ ack: e.id });
}

export const applicationActions = [
  "methods",
  "checkout",
  "status",
  "history",
  "register",
  "refund",
  "subscription",
  "entitlement",
] as const;
export type ApplicationAction = (typeof applicationActions)[number];
export type ApplicationCommand =
  | { action: "subscription"; request: SubscriptionRequest }
  | { action: "entitlement"; subscriber: string }
  | { action: "methods" | "history" | "register" }
  | { action: "checkout" | "status"; orderId: string }
  | { action: "refund"; orderId: string; requestId: string; amountMinor: number; approval: string };
export const applicationPath = "/v2/applications";
export type ApplicationEvent = Readonly<{ scope: ApplicationScope; event: PaymentNotification }>;
const encoder = new TextEncoder();
export function scopeId(scope: ApplicationScope) {
  const { applicationId, tenantId, projectId, storeId, deploymentId, connectionId, environment, generation } =
    scope;
  if (
    Object.keys(scope).length !== 8 ||
    typeof generation !== "string" ||
    ![applicationId, tenantId, projectId, storeId, deploymentId, connectionId].every(
      (v) => typeof v === "string" && /^[\w-]{3,191}$/.test(v),
    ) ||
    !["live", "test"].includes(environment) ||
    !/^[1-9]\d{0,9}$/.test(generation)
  )
    throw Error("PAYMENT_SCOPE");
  return JSON.stringify([
    applicationId,
    tenantId,
    projectId,
    storeId,
    deploymentId,
    connectionId,
    environment,
    generation,
  ]);
}
function bytes(hex: string) {
  if (typeof hex !== "string" || !/^[a-f0-9]{64}$/.test(hex)) throw Error("PAYMENT_SIGNATURE");
  return Uint8Array.from(hex.match(/../g)!, (x) => parseInt(x, 16));
}
function key(secret: string) {
  return crypto.subtle.importKey("raw", bytes(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}
type Direction = "command" | "event" | "subscription";
function signed(direction: Direction, scope: ApplicationScope, body: string, h: Headers) {
  return encoder.encode(
    JSON.stringify([paymentVersion, direction, scopeId(scope), h.get("x-time"), h.get("x-nonce"), body]),
  );
}
export async function signApplication(
  direction: Direction,
  scope: ApplicationScope,
  body: string,
  secret: string,
) {
  const headers = new Headers({
    "content-type": "application/json",
    "x-application": scope.applicationId,
    "x-time": String(Date.now()),
    "x-nonce": crypto.randomUUID(),
  });
  const signature = await crypto.subtle.sign(
    "HMAC",
    await key(secret),
    signed(direction, scope, body, headers),
  );
  headers.set(
    "x-payment-signature",
    Array.from(new Uint8Array(signature), (v) => v.toString(16).padStart(2, "0")).join(""),
  );
  return headers;
}
export async function verifyApplication(
  direction: Direction,
  scope: ApplicationScope,
  body: string,
  headers: Headers,
  secret: string,
) {
  const time = Number(headers.get("x-time")),
    nonce = headers.get("x-nonce");
  if (
    headers.get("x-application") !== scope.applicationId ||
    !nonce ||
    !/^[a-f0-9-]{36}$/.test(nonce) ||
    !Number.isSafeInteger(time) ||
    Math.abs(time - Date.now()) > 30000 ||
    !(await crypto.subtle.verify(
      "HMAC",
      await key(secret),
      bytes(headers.get("x-payment-signature") ?? ""),
      signed(direction, scope, body, headers),
    ))
  )
    throw Error("PAYMENT_SIGNATURE");
  return nonce;
}

// Trusted application server only. Resolve the authenticated buyer and order
// before invoking the SDK. Never forward browser-supplied target or amount.
export function applicationPayments(scope: ApplicationScope, secret: string, send: typeof fetch = fetch, product = "builder_ai") {
  const target = Object.freeze({ ...scope });
  scopeId(target);
  const origin =
    target.environment === "live" ? "https://payments.zoeskoul.com" : "https://payments.zoeskoul.test";
  async function call<T>(command: ApplicationCommand): Promise<T> {
    const body = JSON.stringify({ scope: target, command });
    const headers = await signApplication("command", target, body, secret);
    const r = await send(origin + applicationPath, {
      method: "POST",
      headers,
      body,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) throw Error("PAYMENT_UNAVAILABLE");
    return (await r.json()) as T;
  }
  async function order(action: "checkout" | "status", orderId: string) {
    const result = await call<CheckoutResult>({ action, orderId });
    if (result.orderId !== orderId || !result.paymentId) throw Error("PAYMENT_ORDER");
    if (result.url) {
      const u = new URL(result.url);
      if (result.state !== "pending" || u.protocol !== "https:" || u.username || u.password)
        throw Error("PAYMENT_REDIRECT");
    }
    return result;
  }
  return {
    async subscription(request: SubscriptionRequest) {
      const expected = subscriptionOrigin(target, request.operation);
      const result = await call<{ url: string }>({ action: "subscription", request });
      const url = new URL(result.url);
      if (
        url.origin !== expected ||
        url.pathname !== "/api/billing/application" ||
        url.username ||
        url.password ||
        url.search ||
        !/^#[a-f0-9]{64}$/.test(url.hash)
      )
        throw Error("PAYMENT_REDIRECT");
      return { url: url.href };
    },
    async entitlement(subscriber: string) {
      const event = await call<SubscriptionEvent>({ action: "entitlement", subscriber });
      if (
        event.subscriber !== subscriber ||
        event.product !== product ||
        typeof event.funded !== "boolean" ||
        (event.funded && !(event.until && Date.parse(event.until) > Date.now()))
      )
        throw Error("PAYMENT_SUBSCRIBER");
      return event;
    },
    methods: () => call<PaymentMethod[]>({ action: "methods" }),
    checkout: (id: string) => order("checkout", id),
    status: (id: string) => order("status", id),
    history: () =>
      call<
        Pick<
          PaymentNotification,
          "orderId" | "state" | "version" | "amountMinor" | "currency" | "createdAt"
        >[]
      >({ action: "history" }),
    register: () => call<{ ok: true }>({ action: "register" }),
    refund: (orderId: string, requestId: string, amountMinor: number, approval: string) =>
      call<{ refundId: string; status: string }>({
        action: "refund",
        orderId,
        requestId,
        amountMinor,
        approval,
      }),
  };
}

// Implement commit as ONE durable transaction. Claim nonce and event id,
// lock the local order, compare terms and advance its projection together.
export type FulfillmentTransaction = {
  nonce: (nonce: string) => Promise<boolean>;
  order: (
    orderId: string,
  ) => Promise<{ amountMinor: number; currency: string; version: number; paymentId: string | null }>;
  seen: (eventId: string) => Promise<boolean>;
  apply: (notification: PaymentNotification) => Promise<void>;
};
export async function fulfillPayment(
  scope: ApplicationScope,
  secret: string,
  raw: string,
  headers: Headers,
  commit: (run: (tx: FulfillmentTransaction) => Promise<void>) => Promise<void>,
) {
  if (raw.length > 16384) throw Error("PAYMENT_BODY");
  const nonce = await verifyApplication("event", scope, raw, headers, secret);
  const { scope: received, event: e } = JSON.parse(raw) as ApplicationEvent;
  if (
    scopeId(scope) !== scopeId(received) ||
    e.environment !== scope.environment ||
    e.connectionId !== scope.connectionId ||
    e.storeId !== scope.storeId ||
    !e.paymentId ||
    !e.orderId ||
    e.id !== e.paymentId + "_" + e.version ||
    !Number.isSafeInteger(e.version) ||
    e.version < 1 ||
    !Number.isSafeInteger(e.amountMinor) ||
    e.amountMinor < 1 ||
    !/^[A-Z]{3}$/.test(e.currency) ||
    !["succeeded", "expired", "review", "disputed", "partially_refunded", "refunded"].includes(e.state)
  )
    throw Error("PAYMENT_EVENT");
  let started = false,
    completed = false;
  await commit(async (tx) => {
    if (started) throw Error("PAYMENT_TRANSACTION");
    started = true;
    if (!(await tx.nonce(nonce))) throw Error("PAYMENT_REPLAY");
    const order = await tx.order(e.orderId);
    if (
      order.currency !== e.currency ||
      order.amountMinor !== e.amountMinor ||
      (order.paymentId && order.paymentId !== e.paymentId)
    )
      throw Error("PAYMENT_ORDER");
    if (!Number.isSafeInteger(order.version) || order.version < 0) throw Error("PAYMENT_SEQUENCE");
    if (await tx.seen(e.id)) {
      if (order.version < e.version || order.paymentId !== e.paymentId) throw Error("PAYMENT_SEQUENCE");
    } else {
      if (order.version + 1 !== e.version) throw Error("PAYMENT_SEQUENCE");
      await tx.apply(Object.freeze(e));
    }
    completed = true;
  });
  if (!completed) throw Error("PAYMENT_TRANSACTION");
  return Response.json({ ack: e.id });
}

// Hosted and standalone runtimes inject only this deployment's registered
// signing keys and scope from a trusted server-side binding. A request can
// select an order, never a tenant, account, return URL or provider credential.
export function paymentServer(
  binding: {
    scope: ApplicationScope;
    product?: string;
    requestKey: string;
    eventKey: string;
    authorize: (
      request: Request,
      action: "checkout" | "status" | "refund",
      orderId: string,
    ) => Promise<boolean>;
    authorizeSubscription?: (request: Request, command: SubscriptionRequest | string) => Promise<boolean>;
    subscriptionTransaction?: (run: (tx: SubscriptionTransaction) => Promise<void>) => Promise<void>;
    transaction: (run: (tx: FulfillmentTransaction) => Promise<void>) => Promise<void>;
  },
  send: typeof fetch = fetch,
) {
  const scope = Object.freeze({ ...binding.scope });
  if (binding.requestKey === binding.eventKey) throw Error("PAYMENT_KEY_REUSE");
  const sdk = applicationPayments(scope, binding.requestKey, send, binding.product);
  return {
    register: sdk.register,
    async subscription(request: Request, command: SubscriptionRequest) {
      if (request.method !== "POST" || !(await binding.authorizeSubscription?.(request, command)))
        throw Error("PAYMENT_FORBIDDEN");
      return sdk.subscription(command);
    },
    async entitlement(request: Request, subscriber: string) {
      if (request.method !== "GET" || !(await binding.authorizeSubscription?.(request, subscriber)))
        throw Error("PAYMENT_FORBIDDEN");
      return sdk.entitlement(subscriber);
    },
    async order(request: Request, action: "checkout" | "status", orderId: string) {
      if (
        (action !== "checkout" && action !== "status") ||
        request.method !== (action === "checkout" ? "POST" : "GET") ||
        !(await binding.authorize(request, action, orderId))
      )
        throw Error("PAYMENT_FORBIDDEN");
      return sdk[action](orderId);
    },
    async refund(
      request: Request,
      orderId: string,
      requestId: string,
      amountMinor: number,
      approval: string,
    ) {
      if (request.method !== "POST" || !(await binding.authorize(request, "refund", orderId)))
        throw Error("PAYMENT_FORBIDDEN");
      return sdk.refund(orderId, requestId, amountMinor, approval);
    },
    async webhook(request: Request) {
      if (request.method !== "POST" || !request.body) throw Error("PAYMENT_BODY");
      const reader = request.body.getReader(),
        decoder = new TextDecoder("utf-8", { fatal: true });
      let raw = "",
        length = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > 16384) {
          await reader.cancel();
          throw Error("PAYMENT_BODY");
        }
        raw += decoder.decode(value, { stream: true });
      }
      if (request.headers.get("x-payment-event") === "subscription") {
        if (!binding.subscriptionTransaction) throw Error("PAYMENT_FORBIDDEN");
        return fulfillSubscription(
          scope,
          binding.eventKey,
          raw + decoder.decode(),
          request.headers,
          binding.subscriptionTransaction,
          binding.product,
        );
      }
      return fulfillPayment(
        scope,
        binding.eventKey,
        raw + decoder.decode(),
        request.headers,
        binding.transaction,
      );
    },
  };
}
