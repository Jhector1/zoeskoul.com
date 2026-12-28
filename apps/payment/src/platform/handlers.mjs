import { URL } from "node:url";
export { readBuildHandoffSession as session } from "../../../web/src/lib/auth/buildHandoffStore";
import * as h1 from "../../../web/src/app/api/billing/checkout/route";
import * as h2 from "../../../web/src/app/api/billing/checkout/resume/route";
import * as h3 from "../../../web/src/app/api/billing/checkout/release/route";
import * as h4 from "../../../web/src/app/api/billing/confirm/route";
import * as h5 from "../../../web/src/app/api/billing/platform-sync/route";
import * as h6 from "../../../web/src/app/api/billing/portal/route";
import * as h7 from "../../../web/src/app/api/billing/status/route";
import * as h8 from "../../../web/src/app/api/billing/subscription/resume/route";
import * as h9 from "../../../web/src/app/api/billing/zoebuild-ai-credits/route";
import * as h10 from "../../../web/src/app/api/stripe/webhook/route";
import * as h11 from "../../../web/src/app/api/admin/builder-plans/route";
import * as h12 from "../../../web/src/app/api/admin/builder-plans/activation/route";
import * as h13 from "../../../web/src/app/api/admin/builder-plans/refund-recovery/route";
import * as h14 from "../../../web/src/app/api/admin/billing-promotions/route";
import * as h15 from "../../../web/src/app/api/admin/billing-promotions/[id]/route";
import * as h16 from "../../../zoebuild/src/app/api/billing/checkout/route";
import * as h17 from "../../../zoebuild/src/app/api/billing/plan-change/confirm/route";
import * as h18 from "../../../zoebuild/src/app/api/billing/plan-change/review/route";
import * as h19 from "../../../zoebuild/src/app/api/billing/plan-change/schedule/route";
import * as h20 from "../../../zoebuild/src/app/api/billing/plans/route";
import * as h21 from "../../../zoebuild/src/app/api/billing/portal/route";
import * as h22 from "../../../zoebuild/src/app/api/billing/status/route";
import * as h23 from "../../../zoebuild/src/app/api/billing/subscription/cancel/route";
import * as h24 from "../../../zoebuild/src/app/api/billing/verification/route";
export const routes = {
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
