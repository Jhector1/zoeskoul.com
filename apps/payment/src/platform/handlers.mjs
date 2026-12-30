import {authorizeSubscription} from "./consent";
import {requestAuth as auth} from "../../../web/src/lib/auth/requestAuth";
import {NextRequest} from "next/server";
import {readBuildHandoffSession} from "../../../web/src/lib/auth/buildHandoffStore";
import {createHash} from "node:crypto";
import { URL } from "node:url";
export { readBuildHandoffSession as session } from "../../../web/src/lib/auth/buildHandoffStore";
import * as h1 from "../../canonical/web/billing/checkout";
import * as h2 from "../../canonical/web/billing/checkout/resume";
import * as h3 from "../../canonical/web/billing/checkout/release";
import * as h4 from "../../canonical/web/billing/confirm";
import * as h5 from "../../canonical/web/billing/platform-sync";
import * as h6 from "../../canonical/web/billing/portal";
import * as h7 from "../../canonical/web/billing/status";
import * as h8 from "../../canonical/web/billing/subscription/resume";
import * as h9 from "../../canonical/web/billing/zoebuild-ai-credits";
import * as h10 from "../../canonical/web/stripe/webhook";
import * as h11 from "../../canonical/web/admin/builder-plans";
import * as h12 from "../../canonical/web/admin/builder-plans/activation";
import * as h13 from "../../canonical/web/admin/builder-plans/refund-recovery";
import * as h14 from "../../canonical/web/admin/billing-promotions";
import * as h15 from "../../canonical/web/admin/billing-promotions/edit";
import * as h16 from "../../canonical/zoebuild/billing/checkout";
import * as h17 from "../../canonical/zoebuild/billing/plan-change/confirm";
import * as h18 from "../../canonical/zoebuild/billing/plan-change/review";
import * as h19 from "../../canonical/zoebuild/billing/plan-change/schedule";
import * as h20 from "../../canonical/zoebuild/billing/plans";
import * as h21 from "../../canonical/zoebuild/billing/portal";
import * as h22 from "../../canonical/zoebuild/billing/status";
import * as h23 from "../../canonical/zoebuild/billing/subscription/cancel";
import * as h24 from "../../canonical/zoebuild/billing/verification";
import * as h25 from "../../canonical/web/account/zoebuild-ai-access";
import * as h26 from "../../canonical/web/admin/builder-plans/commercial";
import {activateVerified} from "../../canonical/zoebuild/operations/freeAccount";
import * as h27 from "../../canonical/web/tutoring/credits/checkout";
import * as h28 from "../../canonical/web/tutoring/credits/refund";
import * as h29 from "../../canonical/web/tutoring/credits/saved-card";
import * as h30 from "../../canonical/web/tutoring/payment-method";
import * as h31 from "../../canonical/web/admin/builder-credit-topups";
export const routes = {
  "POST web/billing/application":req=>authorizeSubscription(req,"web",async()=>(await auth())?.user?.id,routes),
  "POST zoebuild/billing/application":req=>authorizeSubscription(req,"zoebuild",async()=>{
    const value=new NextRequest(req.url,{headers:req.headers}).cookies.get("__Host-zoebuild-session")?.value;
    if(!value)return;
    const identity=await readBuildHandoffSession(createHash("sha256").update(value).digest("hex"));
    return identity.authenticated?identity.user?.id:undefined;
  },routes),
  "GET web/admin/builder-credit-topups": h31.GET,
  "POST web/admin/builder-credit-topups": h31.POST,
  "POST web/tutoring/payment-method": h30.POST,
  "GET web/tutoring/payment-method": h30.GET,
  "POST web/tutoring/credits/saved-card": h29.POST,
  "POST web/tutoring/credits/refund": h28.POST,
  "POST web/tutoring/credits/checkout": h27.POST,
  "POST zoebuild/account/free": activateVerified,
  "POST web/admin/builder-plans/commercial": h26.POST,
  "GET web/admin/builder-plans/commercial": h26.GET,
  "POST web/account/zoebuild-ai-access": h25.POST,
  "GET web/account/zoebuild-ai-access": h25.GET,
  "POST web/billing/checkout": h1.POST,
  "GET web/billing/checkout/resume": h2.GET,
  "POST web/billing/checkout/release": h3.POST,
  "POST web/billing/confirm": h4.POST,
  "GET web/billing/platform-sync": h5.GET,
  "POST web/billing/portal": h6.POST,
  "GET web/billing/status": h7.GET,
  "POST web/billing/subscription/resume": h8.POST,
  "POST web/billing/zoebuild-ai-credits": h9.POST,
  "POST web/stripe/webhook": h10.POST,
  "GET web/admin/builder-plans": h11.GET,
  "POST web/admin/builder-plans": h11.POST,
  "GET web/admin/builder-plans/activation": h12.GET,
  "POST web/admin/builder-plans/activation": h12.POST,
  "POST web/admin/builder-plans/refund-recovery": h13.POST,
  "GET web/admin/billing-promotions": h14.GET,
  "POST web/admin/billing-promotions": h14.POST,
  "PATCH web/admin/billing-promotions/edit": (req) =>
    h15.PATCH(req, { params: Promise.resolve({ id: new URL(req.url).searchParams.get("campaign") }) }),
  "POST zoebuild/billing/checkout": h16.POST,
  "POST zoebuild/billing/plan-change/confirm": h17.POST,
  "GET zoebuild/billing/plan-change/review": h18.GET,
  "GET zoebuild/billing/plan-change/schedule": h19.GET,
  "POST zoebuild/billing/plan-change/schedule": h19.POST,
  "GET zoebuild/billing/plans": h20.GET,
  "POST zoebuild/billing/portal": h21.POST,
  "GET zoebuild/billing/status": h22.GET,
  "POST zoebuild/billing/subscription/cancel": h23.POST,
  "GET zoebuild/billing/verification": h24.GET,
};
