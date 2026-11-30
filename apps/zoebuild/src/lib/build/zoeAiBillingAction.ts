/** Fixed product copy and same-origin destinations only. Never an access or payment authority. */
export const AI_EDIT_ACCESS_MESSAGE = "AI editing access is not active for this account. Credit balance and editing access are separate. No project source was changed.";
export const AI_INTENT_BILLING_MESSAGE = "AI spending is not ready for this request. No intent AI request was executed. Adding credits will not fix the setup.";
export const AI_EDIT_BILLING_MESSAGE = "AI editing is not ready for this request. No targeted edit was executed. Earlier AI work may already have used credits.";
export const AI_ANSWER_BILLING_MESSAGE = "AI spending is not ready for this request. No answer was generated. Earlier AI work may already have used credits.";
const legacyAccess = "AI editing permission is not active for this account. Open ZoeBuild Billing → AI credit balance to check your feature grant. No project source was changed.";
const legacyIntent = "Metered Zoé interpretation is not yet approved; no intent AI request was executed. Check ZoeBuild Billing for readiness.";
const legacyEdit = "Metered targeted editing is not yet approved. No targeted edit was executed. The earlier intent request may already have used credits; check wallet activity before retrying.";

export function zoeBillingUrl(locale: string, destination: "access" | "wallet" | "buy" | "billing") {
  const safeLocale = locale === "fr" || locale === "ht" ? locale : "en";
  const anchor = {access:"#builder-plan-heading",wallet:"#zoebuild-ai-credit-heading",buy:"#zoebuild-credit-buy-heading",billing:""}[destination];
  return `/${safeLocale}/billing${anchor}`;
}

/** Recognize exact product-owned notices, including prior saved chat messages.
 * A match only offers navigation; it cannot grant access, bill, or submit a prompt. */
export function zoeAiBillingAction(role: "user" | "assistant", text: string, locale: string) {
  if (role !== "assistant") return null;
  if (text === AI_EDIT_ACCESS_MESSAGE || text === legacyAccess)
    return {label:"Manage AI access", href:zoeBillingUrl(locale,"access"), detail:"Buying credits alone does not activate AI editing."};
  if ([AI_INTENT_BILLING_MESSAGE,AI_EDIT_BILLING_MESSAGE,AI_ANSWER_BILLING_MESSAGE,legacyIntent,legacyEdit].includes(text))
    return {label:"View billing status", href:zoeBillingUrl(locale,"wallet"), detail:"AI setup must be ready before credits can be spent."};
  return null;
}
