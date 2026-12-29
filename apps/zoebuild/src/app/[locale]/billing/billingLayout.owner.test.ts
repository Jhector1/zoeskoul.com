import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
const read=(file:string)=>readFileSync(new URL(`./${file}`,import.meta.url),"utf8");
describe("V12J.28E billing page hierarchy",()=>{
 it("uses one purchase trigger and keeps recovery mounted in the shared dialog",()=>{
  const page=read("BuilderBillingClient.tsx");
  const purchase=page.indexOf("<AiCreditPacksPanel locale={locale} open={creditPurchaseOpen}");
  const wallet=page.indexOf("<AiCreditsPanel locale={locale} onAddCredits=");
  const subscription=page.indexOf('<section aria-labelledby="builder-plan-heading"');
  expect(purchase).toBeGreaterThan(0);
  expect(wallet).toBeGreaterThan(0);
  expect(subscription).toBeGreaterThan(wallet);
  expect(purchase).toBeGreaterThan(subscription);
  expect(page).not.toContain("<NativeStoragePanel");
  expect(read("AiCreditsPanel.tsx")).toContain('aria-haspopup="dialog" onClick={onAddCredits}');
  expect(page).toContain('{(returnState!=="success"||subscribed)&&<AiCreditPacksPanel locale={locale} open={creditPurchaseOpen}');
 });
 it("uses a single full-width credit wallet",()=>{
  const page=read("BuilderBillingClient.tsx");
  expect(page).not.toContain('grid items-start gap-2 md:grid-cols-2');
  expect(page).not.toContain('xl:grid-cols-[minmax(0,1fr)_minmax(350px,0.95fr)]');
 });
 it("uses one compact page heading and flat credit surfaces",()=>{
  const page=read("page.tsx");
  const purchase=read("AiCreditPacksPanel.tsx");
  const custom=read("CustomAiCreditTopUp.tsx");
  expect(page).toContain("className={styles.page}");
  const css=read("BillingPage.module.css");
  expect(css).toContain("1040px");
  expect(css).toContain("border-radius: 6px");
  expect(css).toContain("padding: 8px");
  expect(css).toContain("box-shadow: none");
  expect(read("BuilderBillingClient.tsx")).not.toContain("<header");
  expect(purchase).not.toContain("ui-page-surface");
  expect(custom).toContain('className="min-w-0 space-y-2.5"');
  expect(custom).toContain("grid-cols-2 gap-1.5");
 });
 it("keeps compact secondary actions and full-size payment controls",()=>{
  expect(read("page.tsx")).toContain("text-base font-semibold tracking-tight");
  expect(read("BuilderBillingClient.tsx")).toContain("min-h-9");
  expect(read("NativeStoragePanel.tsx")).toContain("min-h-7");
  expect(read("AiCreditsPanel.tsx")).toContain("min-h-7");
  expect(read("CustomAiCreditTopUp.tsx")).toContain("min-h-9 rounded-md border");
  expect(read("CustomAiCreditTopUp.tsx")).toContain("min-h-9");
  for(const name of ["BuilderBillingClient.tsx","NativeStoragePanel.tsx","AiCreditsPanel.tsx","AiCreditPacksPanel.tsx","CustomAiCreditTopUp.tsx"]){
   expect(read(name)).not.toMatch(/\bshadow-(sm|md|lg|xl)\b/);
  }
 });
 it("keeps customer usage collapsible and actual wallet data visible without technical accounting details",()=>{
  const wallet=read("AiCreditsPanel.tsx");
  expect(wallet).toContain('BigInt(snapshot.subscriptionAvailableUnits)+BigInt(snapshot.purchasedAvailableUnits)');
  expect(wallet).toContain('formatCustomerCredits(paidUnits.toString(),locale)');
  expect(wallet).toContain('Recent usage');
  expect(wallet).toContain('customerUsageUnits(entry)');
  expect(wallet).toContain('formatCustomerCredits(entry.units,locale)');
  expect(wallet).toContain('customerPlanAccess(snapshot)');
  for(const text of ['View exact ledger units','Activity & access details','Account grants','Reviewed model billing profiles','Operational approvals','availableDeltaUnits','reservedDeltaUnits'])expect(wallet).not.toContain(text);
 });
 it("keeps live custom checkout disabled and existing Stripe safety checks intact",()=>{
  const packs=read("AiCreditPacksPanel.tsx");
  const custom=read("CustomAiCreditTopUp.tsx");
  expect(packs).toContain('enabled={catalog.mode!=="live"&&Boolean(hasTestOffer)&&!busy}');
  expect(packs).toContain('hasTestOffer');
  expect(packs).toContain('getOrCreateCreditCheckoutAttempt');
  expect(custom).toContain('getOrCreateCustomCreditCheckoutAttempt');
  const policy=read("customAiCreditTopUpPolicy.ts");
  // The validator is shared by new and resumed checkouts. Require its exact
  // Stripe hostname check instead of searching the component for inline code.
  expect(custom).toContain("trustedStripeCheckoutUrl");
  expect(policy).toContain('target.protocol!=="https:"');
  expect(policy).toContain('target.hostname!=="checkout.stripe.com"');
  expect(policy).toContain('target.username||target.password');
 });
});

describe("V1 subscription package presentation",()=>{
 it("places compact four-package cards above storage and one-time purchases",()=>{
  const page=read("BuilderBillingClient.tsx");const cards=read("BuilderPackageCards.tsx");
  expect(page.indexOf("<BuilderPackageCards")).toBeGreaterThan(0);
  expect(page).not.toContain("<NativeStoragePanel");
  expect(read("../projects/[buildProjectId]/SiteSettingsWorkspacePanel.tsx")).toContain("<NativeStoragePanel projectId=");
  for(const name of ["Free","Basic","Intermediate","Advanced"])expect(cards).toContain(`label:"${name}"`);
  expect(cards).toContain("sm:grid-cols-2 lg:grid-cols-4");expect(cards).toContain("rounded-md");expect(cards).toContain("p-3");
 });
 it("shows Free alongside the paid catalog without implying unverified active entitlements or checkout",()=>{
  const cards=read("BuilderPackageCards.tsx");
  expect(cards).toContain('const displayPackages=[{key:"free",label:"Free"},...packages] as const');
  expect(cards).toContain('preview?.length===3');
  expect(cards).toContain('isFree?undefined:reviewed?.find');
  expect(cards).toContain('formatBuilderBillingAmount(locale,"usd",0)');
  expect(cards).toContain('{formatCustomerCredits(freeMonthlyUnits,locale)} AI credits / month');
  expect(cards).not.toContain("BUILDER_FREE_MONTHLY_UNITS");
  expect(cards).toContain("Monthly allowance unavailable");
  expect(cards).toContain('AI chat · Fast model only');
  expect(cards).toContain('Free activates automatically on sign-in.');
  expect(cards).not.toContain('Free chat is not available yet.');
  expect(cards).toContain('isFree?(currentPackageKey?"Available after paid period":freeStatus?.kind==="eligible"?"Activating automatically":"Account check required"):subscriptionRecovery?"Resolve current subscription first":"Choose plan"');
  expect(cards).toContain('subscriptionRecovery&&isCurrent&&onManageSubscription?');
  expect(cards).toContain('onClick={()=>void onManageSubscription()}');
  expect(cards).toContain('const checkoutOffer=!isFree&&plan&&!currentPackageKey');
  expect(cards).toContain('<button type="button" disabled');
  expect(cards).not.toContain('/api/billing/checkout');
 });
 it("uses the independent credit ledger to confirm Free without Stripe verification",()=>{
  const page=read("BuilderBillingClient.tsx"),wallet=read("AiCreditsPanel.tsx");
  expect(page).toContain('const freeStatus=verification?.subscriptionActive===true||returnState==="success"?null:ledgerFreeStatus;');
  expect(page).toContain("onFreeAccount={setLedgerFreeStatus}");
  expect(wallet).toContain("onFreeAccount?.(data.freeAccount??null)");
  expect(wallet).toContain("onFreeAccount?.(null)");
 });
 it("highlights only a verified current Free or paid package in green",()=>{
  const page=read("BuilderBillingClient.tsx");const cards=read("BuilderPackageCards.tsx");
  expect(page).toContain("currentPackageKey={subscribed?verification?.currentPackageKey??verification?.subscriptionPackageKey??null:null}");
  expect(cards).toContain('const isCurrent=isFree?freeStatus?.kind==="active"&&!currentPackageKey:currentPackageKey===key');
  expect(cards).toContain("data-current-plan={isCurrent}");
  expect(cards).toContain("border-emerald-500/50 bg-emerald-500/10");
  expect(cards).toContain("bg-emerald-700 text-white");
  expect(cards).toContain('isCurrent?"Current plan":isScheduled?"Scheduled plan":isFree?(currentPackageKey?"Available after paid period":freeStatus?.kind==="eligible"?"Activating automatically":"Account check required"):subscriptionRecovery?"Resolve current subscription first":"Choose plan"');
  expect(cards).toContain("const fundedCurrent=isCurrent&&!subscriptionRecovery");
  expect(cards).toContain("fundedCurrent&&<span");
  expect(cards).toContain("Payment review");
 });
 it("allows a mode-matched verified upgrade confirmation, never a new checkout",()=>{
  const page=read("BuilderBillingClient.tsx");const cards=read("BuilderPackageCards.tsx");
  expect(page).toContain('reviewEnabled={subscribed&&Boolean(verification?.currentPackageKey)&&Boolean(plans?.checkoutMode)&&verification?.mode===plans?.checkoutMode&&plans?.checkoutAvailability!=="temporarily_unavailable"&&!busy&&!cancellationSubmitted}');
  expect(cards).toContain('/api/billing/plan-change/review?target=');
  expect(cards).toContain('typeof data.confirmationEnabled!=="boolean"');
  expect(cards).toContain('data.blocker==="UPGRADE_CONFIRMATION_READY"');
  expect(cards).toContain('fetch("/api/billing/plan-change/confirm",{method:"POST"');
  expect(cards).toContain('confirmationLock.current=true');
  expect(cards).toContain('do not submit another payment');
  expect(cards).toContain('!isCurrent&&!loading&&Boolean(reviewed)');
  expect(cards).toContain('No payment, plan, credits or files have been changed.');
  expect(cards).not.toContain('/api/billing/checkout');
 });
 it("opens the native accessible modal and requires an executable quote for confirmation",()=>{
  const cards=read("BuilderPackageCards.tsx");
  expect(cards).toContain('aria-haspopup="dialog"');
  expect(cards).toContain('showReview&&review&&<dialog');
  expect(cards).toContain('dialog.showModal()');
  expect(cards).toContain('aria-labelledby="builder-plan-change-title"');
  expect(cards).toContain('aria-describedby="builder-plan-change-timing"');
  expect(cards).toContain('onCancel={event=>{event.preventDefault();if(!confirmationLock.current)setReview(null);}}');
  expect(cards).toContain('if(dialog.open)dialog.close()');
  expect(cards).toContain('trigger.focus()');
  expect(cards).toContain('backdrop:bg-black/45');
  expect(cards).toContain('disabled={!review.confirmationEnabled||(review.direction==="upgrade"&&!review.upgradeProration)||confirming}');
  expect(cards).toContain('onClick={()=>void confirmChange()}');
  expect(cards).not.toContain('<section aria-label="Plan change review"');
 });
 it("renders only verified scheduled changes and blocks competing reviews",()=>{
  const cards=read("BuilderPackageCards.tsx");
  expect(cards).toContain('schedule?.kind==="none"');
  expect(cards).toContain('Scheduled change to');
  expect(cards).toContain('isScheduled?"Scheduled plan"');
  expect(cards).toContain('Plan change status unavailable. Refresh billing before making changes.');
  expect(cards).toContain('data.blocker==="DOWNGRADE_CONFIRMATION_READY"');
  expect(cards).toContain('fetch("/api/billing/plan-change/schedule",{method:"POST"');
  expect(cards).toContain('do not submit another schedule');
 });
 it("keeps the confirmation popup compact and separates monthly prices from the estimate",()=>{
  const cards=read("BuilderPackageCards.tsx");
  const dialog=cards.slice(cards.indexOf('showReview&&review&&<dialog'),cards.indexOf('</dialog>'));
  expect(dialog).toContain('max-w-sm');
  expect(dialog).toContain('space-y-3 text-xs leading-relaxed');
  expect(dialog).toContain('aria-label="Monthly price comparison"');
  expect(dialog).toContain('review.currentMonthlyAmountMinor');
  expect(dialog).toContain('review.targetMonthlyAmountMinor');
  expect(dialog).toContain('Estimated upgrade adjustment');
  expect(dialog).toContain('Stripe estimate, not a final charge.');
  expect(dialog).toContain('"Unavailable"');
  expect(dialog).toContain('review.currentPeriodEnd');
  expect(dialog).toContain('review.targetMonthlyCredits!==null&&review.targetStorageBytes!==null');
  expect(dialog).not.toMatch(/text-base|text-lg|shadow-(sm|md|lg|xl)/);
 });
 it("offers explicit immediate cancellation independently of paid spending and awaits reconciliation",()=>{
  const page=read("BuilderBillingClient.tsx");
  expect(page).toContain('fetch("/api/billing/subscription/cancel"');
  expect(page).toContain('window.confirm("End your ZoeBuild subscription now?');
  const details=page.slice(page.indexOf('aria-label="Builder plan benefits and limitations"'));
  expect(details).toContain('subscribed&&verification?.immediateCancellationBinding&&<div');
  expect(details).toContain('onClick={()=>void cancelImmediately()}');
  expect(page.slice(0,page.indexOf('aria-label="Builder plan benefits and limitations"'))).not.toContain('>Cancel immediately</button>');
  expect(page).not.toContain('"Cancel at period end"');
  expect(page).toContain('loading:isLoading||refreshing||!plans||cancellationSubmitted');
  expect(page).toContain('No automatic refund will be issued.');
 });
 it("keeps non-authorized drafts non-purchasable and preserves subscription management",()=>{
  const page=read("BuilderBillingClient.tsx");const cards=read("BuilderPackageCards.tsx");
  expect(cards).toContain("Draft · not for sale");expect(cards).toContain('<button type="button" disabled');
  expect(page).toContain('fetch("/api/billing/checkout"');
  expect(page).toContain('const authorized=offerFor(offer.key)');
  expect(page).toContain('checkoutAttempt.current??=');
  expect(page).toContain('trustedStripeCheckoutUrl(data.url)');
  expect(cards).toContain('checkoutOffer&&onChoosePackage?');
  expect(cards).toContain('checkoutOffer.action==="resume"?"Resume checkout"');
  expect(page).toContain('fetch("/api/billing/portal"');
  expect(page).toContain('onManageSubscription={manageSubscription}');
  expect(cards).toContain('Switch to Free at renewal');
  expect(cards).toContain('isFree&&(checkoutMode==="live"||checkoutMode==="test")&&reviewEnabled');
  expect(cards).toContain('pending===key?"Checking…":"Switch plan"');
  expect(cards).toContain('checkoutMode==="test"&&(freeCheckoutOffers.length||currentPackageKey)?"Test checkout · no real charge":"Draft · not for sale"');
  expect(cards).toContain('schedule?.kind==="none"&&!cancellationScheduled');
  expect(cards).toContain('Free eligibility is checked after the paid period and unsettled funding end.');
 });
});

describe("V1 compact billing overview",()=>{
  it("keeps purchase form in a single modal without hiding payment recovery",()=>{
   const topup=read("CustomAiCreditTopUp.tsx");
   expect(topup).toContain("if(buying&&!enabled)return");
   expect(read("AiCreditPacksPanel.tsx")).toContain('busy={busy||customBusy} keepMounted');
   expect(read("AiCreditPacksPanel.tsx")).toContain('inspectPendingCustomCreditCheckout');
   expect(topup).toContain('const buying=recovery.kind==="buy"');
   expect(topup).not.toContain('setExpanded');
   expect(read("AiCreditPacksPanel.tsx")).toContain('onOpenRef.current()');
   for(const state of ["finish","checking","settling","problem"])expect(topup).toContain(`recovery.kind==="${state}"`);
  });
  it("keeps wallet restrictions and storage warnings outside collapsed details",()=>{
   const wallet=read("AiCreditsPanel.tsx");const storage=read("NativeStoragePanel.tsx");
   expect(wallet.indexOf("snapshot.walletFrozen&&")).toBeLessThan(wallet.indexOf("<details"));
   expect(storage.indexOf("warning&&")).toBeLessThan(storage.indexOf("<details"));
   expect(wallet).toContain("<ZoeBuildSkeleton/>");expect(storage).toContain("<ZoeBuildSkeleton/>");
   expect(storage).toContain("Recover unused uploads");
  });
 });


describe("V1 subtle lower billing panels",()=>{
 it("uses normal-weight labels and quiet secondary controls",()=>{
  expect(read("AiCreditsPanel.tsx")).toContain('id="zoebuild-ai-credit-heading" className="flex items-center gap-1.5 text-sm font-medium"');
  for(const [file,id] of [["NativeStoragePanel.tsx","native-storage-heading"],["BuilderBillingClient.tsx","builder-plan-heading"]]){
   expect(read(file)).toContain(`id="${id}" className="text-xs font-normal"`);
  }
  expect(read("AiCreditPacksPanel.tsx")).toContain("Stripe test mode · No real charge");
  expect(read("AiCreditPacksPanel.tsx")).toContain("Stripe live mode · A confirmed purchase initiates a real charge.");
  expect(read("NativeStoragePanel.tsx")).toContain('aria-label="Native storage used and reserved"');
  expect(read("CustomAiCreditTopUp.tsx")).toContain("min-h-9 w-full rounded-md bg-slate-950");
 });
});

describe("V1 subscription feature comparison",()=>{
 it("uses published policy for all package features without claiming readiness",()=>{
  const cards=read("BuilderPackageCards.tsx");
  expect(cards).not.toContain("plan.features.includes(feature)");
  expect(cards).toContain("packageCapabilityDisplay(capabilityPolicy,key,feature)");
  expect(cards).not.toContain("— Disabled");
  expect(cards).not.toContain(">Unknown<");
  expect(cards).toContain('if(state==="unknown")return loading?<li');
  expect(cards).toContain("BUILDER_PLAN_FEATURE_ROWS.map");
  expect(cards).toContain('state==="configured"?"✓":"—"');
  expect(cards).toContain("Plan details are temporarily unavailable");
  expect(cards).toContain("Domain registration and renewal are not included");
  expect(cards).not.toContain("Draft features are not active entitlements");
  expect(cards).not.toMatch(/font-(bold|semibold)/);
  expect(cards).not.toMatch(/shadow-(sm|md|lg|xl)/);
 });
});

 describe("Single purchase dialog",()=>{
 it("preserves existing chat billing links and native focus/reduced motion",()=>{
   const packs=read("AiCreditPacksPanel.tsx");
   expect(packs).toContain('current.hash!=="#zoebuild-credit-buy-heading"');
   expect(packs).toContain('window.addEventListener("hashchange",openFromHash)');
   expect(packs).toContain('title="Add credits"');
   const shell=read("../../../components/builder/ZoeProjectPopup.tsx");
   expect(shell).toContain('open||keepMounted?children:null');
   expect(shell).toContain('dialog.showModal()');
   expect(shell).toContain('previous.focus()');
   const css=read("../../../components/builder/ProjectMediaLibrary.module.css");
   expect(css).toContain('prefers-reduced-motion: no-preference');
   expect(css).toContain('140ms ease-out');
 });
});

it("rechecks plan-change state after confirmation and offers only an existing verified invoice",()=>{
 const cards=read("BuilderPackageCards.tsx");
 expect(cards).toContain("[reviewEnabled,currentPackageKey,cancellationScheduled,confirmationStatus]");
 expect(cards).toContain('schedule?.kind==="pending_payment"');
 expect(cards).toContain('verifiedHostedStripeInvoiceUrl(schedule.paymentUrl)');
 expect(cards).toContain('Complete payment');
 expect(cards).toContain('rel="noopener noreferrer"');
 expect(cards).toContain('schedule?.kind==="cancellation_scheduled"');
 expect(cards).toContain('schedule?.kind==="none"');
});
