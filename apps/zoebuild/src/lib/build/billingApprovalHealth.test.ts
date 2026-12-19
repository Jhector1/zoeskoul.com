import {describe,it,expect} from "vitest";
import {summarizeBillingApprovalHealth} from "./billingApprovalHealth";
const day=86400000,now=Date.parse("2026-12-19T18:00:00Z");
const at=(d:number)=>new Date(now-d*day).toISOString();
describe("billing approval expiry projection",()=>{
 it("uses the earliest approval deadline regardless of order",()=>{expect(summarizeBillingApprovalHealth([at(0),at(5),at(1)],now,true)).toEqual({state:"renewal_due",observedAt:now,expiresAt:new Date(now+2*day).toISOString()});});
 it("reports current, exact deadline and expired",()=>{expect(summarizeBillingApprovalHealth([at(0),at(1),at(2)],now,true).state).toBe("ready");expect(summarizeBillingApprovalHealth([at(0),at(7),at(2)],now,true).state).toBe("expired");expect(summarizeBillingApprovalHealth([at(8),at(1),at(2)],now,false).state).toBe("expired");});
 it("does not mark missing, invalid, future or failed runtime admission healthy",()=>{for(const dates of [[],[at(0),"bad",at(1)],[at(-1),at(1),at(0)]])expect(summarizeBillingApprovalHealth(dates,now,true).state).toBe("unavailable");expect(summarizeBillingApprovalHealth([at(0),at(1),at(2)],now,false).state).toBe("unavailable");});
});
