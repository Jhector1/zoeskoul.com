/** Fixed product copy and same-origin destinations only. Never an access or payment authority. */
export const AI_EDIT_ACCESS_MESSAGE = "AI editing access is not active for this account. Credit balance and editing access are separate. No project source was changed.";
export const AI_INTENT_BILLING_MESSAGE = "AI spending is not ready for this request. No intent AI request was executed. Adding credits will not fix the setup.";
export const AI_EDIT_BILLING_MESSAGE = "AI editing is not ready for this request. No targeted edit was executed. Earlier AI work may already have used credits.";
export const AI_ANSWER_BILLING_MESSAGE = "AI spending is not ready for this request. No answer was generated. Earlier AI work may already have used credits.";
const legacyAccess = "AI editing permission is not active for this account. Open ZoeBuild Billing → AI credit balance to check your feature grant. No project source was changed.";
const legacyIntent = "Metered Zoé interpretation is not yet approved; no intent AI request was executed. Check ZoeBuild Billing for readiness.";
const legacyEdit = "Metered targeted editing is not yet approved. No targeted edit was executed. The earlier intent request may already have used credits; check wallet activity before retrying.";

export const AI_CREDIT_SHORTAGE_MESSAGE = "Not enough AI credits to continue this task. Any saved work is preserved. No verified source was replaced. Earlier completed steps may have used credits.";
export const AI_PLAN_ACCESS_MESSAGE="Your current plan does not include this feature. No new media generation was started.";
export const AI_IMAGE_PLAN_MESSAGE="Your current plan does not include image generation. No new image generation was started.";
export const AI_VIDEO_PLAN_MESSAGE="Your current plan does not include video generation. No new video generation was started.";
export const AI_VIDEO_CREDIT_SHORTAGE_MESSAGE = "Not enough AI credits for this video. No new video generation was started. Review your credits in Billing.";
export const AI_REPAIR_CREDIT_SHORTAGE_MESSAGE = "Repair needs additional AI credits. No repair was saved.";
export function aiCreditShortageMessage(stagedFiles=0):string {
  return Number.isSafeInteger(stagedFiles)&&stagedFiles>0 ?
    `Not enough AI credits to continue this task. Your ${stagedFiles} generated ${stagedFiles===1?"file is":"files are"} preserved in Saved generation work. No verified source was replaced. Earlier completed steps may have used credits.` :
    AI_CREDIT_SHORTAGE_MESSAGE;
}
const legacyShortage="Insufficient AI credits. Earlier completed steps may have consumed credits. No verified source was saved.";
function isCreditShortageNotice(text:string):boolean {
  if([AI_CREDIT_SHORTAGE_MESSAGE,AI_VIDEO_CREDIT_SHORTAGE_MESSAGE,AI_REPAIR_CREDIT_SHORTAGE_MESSAGE,legacyShortage,"Insufficient AI credits for this request."].includes(text))return true;
  const current=/^Not enough AI credits to continue this task\. Your ([1-9]\d*) generated (?:file is|files are) preserved in Saved generation work\. No verified source was replaced\. Earlier completed steps may have used credits\.$/.exec(text);
  if(current&&current[0]===text&&Number.isSafeInteger(Number(current[1])))return aiCreditShortageMessage(Number(current[1]))===text;
  const legacy=/^Insufficient AI credits\. ([1-9]\d*) generated file\(s\) are preserved in a private working checkpoint\. The last verified source is unchanged\.$/.exec(text);
  return !!legacy&&legacy[0]===text&&Number.isSafeInteger(Number(legacy[1]));
}
export type ZoeAiBillingAction=Readonly<{label:string;href:string;detail:string;secondary?:Readonly<{label:string;href:string}>}>;
export function zoeBillingUrl(locale: string, destination: "access" | "wallet" | "buy" | "billing") {
  const safeLocale = locale === "fr" || locale === "ht" ? locale : "en";
  const anchor = {access:"#subscription-plans",wallet:"#zoebuild-ai-credit-heading",buy:"#zoebuild-credit-buy-heading",billing:""}[destination];
  return `/${safeLocale}/billing${anchor}`;
}

/** Shared navigation for a typed funding rejection, not an authorization. */
export function zoeCreditShortageBillingAction(locale:string):ZoeAiBillingAction {
  return {label:"Add credits",href:zoeBillingUrl(locale,"buy"),secondary:{label:"Billing",href:zoeBillingUrl(locale,"billing")},
    detail:"After adding credits, return here. If Saved generation work is available, use Resume generation to continue the same task."};
}

/** Recognize exact product-owned notices, including prior saved chat messages.
 * A match only offers navigation; it cannot grant access, bill, or submit a prompt. */
export function zoeAiBillingAction(role: "user" | "assistant", text: string, locale: string):ZoeAiBillingAction|null {
  if (role !== "assistant") return null;
  if(text===AI_PLAN_ACCESS_MESSAGE||text===AI_IMAGE_PLAN_MESSAGE||text===AI_VIDEO_PLAN_MESSAGE)return {label:"View plans",href:zoeBillingUrl(locale,"billing"),detail:"Choose a plan that includes this feature."};
  if (isCreditShortageNotice(text)) return zoeCreditShortageBillingAction(locale);
  if (text === AI_EDIT_ACCESS_MESSAGE || text === legacyAccess)
    return {label:"Manage AI access", href:zoeBillingUrl(locale,"access"), detail:"Buying credits alone does not activate AI editing."};
  if ([AI_INTENT_BILLING_MESSAGE,AI_EDIT_BILLING_MESSAGE,AI_ANSWER_BILLING_MESSAGE,legacyIntent,legacyEdit].includes(text))
    return {label:"View billing status", href:zoeBillingUrl(locale,"wallet"), detail:"AI setup must be ready before credits can be spent."};
  return null;
}
