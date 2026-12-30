/** Private platform operations. The transport signs method, service, path,
 * original query, selected headers and bytes. No application may choose a
 * different platform audience by changing its URL. */
export const paymentVersion = "payment.v2" as const;
export const platformOperations = [
  "POST web/billing/application",
  "POST zoebuild/billing/application",
  "GET web/admin/builder-credit-topups",
  "POST web/admin/builder-credit-topups",
  "POST web/tutoring/payment-method",
  "GET web/tutoring/payment-method",
  "POST web/tutoring/credits/saved-card",
  "POST web/tutoring/credits/refund",
  "POST web/tutoring/credits/checkout",
  "POST zoebuild/account/free",
  "POST web/admin/builder-plans/commercial",
  "GET web/admin/builder-plans/commercial",
  "POST web/account/zoebuild-ai-access",
  "GET web/account/zoebuild-ai-access",
  "POST web/billing/checkout",
  "GET web/billing/checkout/resume",
  "POST web/billing/checkout/release",
  "POST web/billing/confirm",
  "GET web/billing/platform-sync",
  "POST web/billing/portal",
  "GET web/billing/status",
  "POST web/billing/subscription/resume",
  "POST web/billing/zoebuild-ai-credits",
  "POST web/stripe/webhook",
  "GET web/admin/builder-plans",
  "POST web/admin/builder-plans",
  "GET web/admin/builder-plans/activation",
  "POST web/admin/builder-plans/activation",
  "POST web/admin/builder-plans/refund-recovery",
  "GET web/admin/billing-promotions",
  "POST web/admin/billing-promotions",
  "PATCH web/admin/billing-promotions/edit",
  "POST zoebuild/billing/checkout",
  "POST zoebuild/billing/plan-change/confirm",
  "GET zoebuild/billing/plan-change/review",
  "GET zoebuild/billing/plan-change/schedule",
  "POST zoebuild/billing/plan-change/schedule",
  "GET zoebuild/billing/plans",
  "POST zoebuild/billing/portal",
  "GET zoebuild/billing/status",
  "POST zoebuild/billing/subscription/cancel",
  "GET zoebuild/billing/verification",
] as const;
export type PlatformOperation = (typeof platformOperations)[number];
export type PlatformPath<S extends "web" | "zoebuild"> =
  Extract<PlatformOperation, `${string} ${S}/${string}`> extends `${string} ${S}/${infer P}` ? P : never;
export function platformOperation(service: string, path: string, method: string): PlatformOperation {
  const op = method + " " + service + "/" + path;
  const supported = platformOperations.find((entry) => entry === op);
  if (!supported) throw Error("UNSUPPORTED_PAYMENT_OPERATION");
  return supported;
}
