import {describe,it,expect,vi} from "vitest";
import {projectLiveCheckoutOffers,retireVerifiedBuilderCheckout} from "./builderPendingCheckout";
const owner={userId:"u",customerId:"cus_u",attemptId:"old"};
const session={id:"cs_live_x",livemode:true,mode:"subscription",status:"open",payment_status:"unpaid",subscription:null,customer:owner.customerId,client_reference_id:owner.userId,metadata:{userId:owner.userId,checkoutAttemptId:owner.attemptId,billingProduct:"builder_ai",useTrial:"false",priceId:"price_basic"},line_items:{has_more:false,data:[{price:{id:"price_basic"},quantity:1}]}};
const plans=[{key:"basic",priceId:"price_basic"},{key:"intermediate",priceId:"price_intermediate"},{key:"advanced",priceId:"price_advanced"}] as const;
function fixture(){const retrieve=vi.fn().mockResolvedValueOnce(session).mockResolvedValue({...session,status:"expired"});const expire=vi.fn().mockResolvedValue(undefined);const release=vi.fn().mockResolvedValue(true);return {owner,sessionId:session.id,priceId:"price_basic",retrieve,expire,release};}
describe("live pending checkout",()=>{
 it("offers all plans, with explicit switches and one resume",()=>{
  const offers=projectLiveCheckoutOffers(plans,{action:"resume",selectedPrice:"price_basic",pending:{attemptId:"old"}});
  expect(offers.map(o=>[o.action,o.pendingAttemptId])).toEqual([["resume","old"],["switch","old"],["switch","old"]]);
 });
 it("projects ordinary choices when no pending checkout exists",()=>expect(projectLiveCheckoutOffers(plans,{action:"choose",selectedPrice:null}).map(o=>o.action)).toEqual(["choose","choose","choose"]));
 it("expires and independently verifies before CAS release",async()=>{const f=fixture();expect(await retireVerifiedBuilderCheckout(f)).toBe(true);expect(f.retrieve).toHaveBeenCalledTimes(2);expect(f.expire).toHaveBeenCalledWith(session.id);expect(f.release).toHaveBeenCalledWith(owner.userId,owner.attemptId);});
 it("handles an already expired session without expiring again",async()=>{const f=fixture();f.retrieve.mockReset().mockResolvedValue({...session,status:"expired"});expect(await retireVerifiedBuilderCheckout(f)).toBe(true);expect(f.expire).not.toHaveBeenCalled();});
 it.each([{status:"complete"},{payment_status:"paid"},{customer:"cus_other"},{livemode:false},{subscription:"sub_paid"},{metadata:{...session.metadata,billingProduct:"learning"}},{metadata:{...session.metadata,checkoutAttemptId:"new"}}])("never expires or releases unrelated or paid evidence %j",async patch=>{const f=fixture();f.retrieve.mockReset().mockResolvedValue({...session,...patch});expect(await retireVerifiedBuilderCheckout(f)).toBe(false);expect(f.expire).not.toHaveBeenCalled();expect(f.release).not.toHaveBeenCalled();});
 it("does not release when payment wins the expiration race",async()=>{const f=fixture();f.retrieve.mockReset().mockResolvedValueOnce(session).mockResolvedValue({...session,status:"complete",payment_status:"paid"});expect(await retireVerifiedBuilderCheckout(f)).toBe(false);expect(f.release).not.toHaveBeenCalled();});
 it("keeps the reservation when the expiry outcome is unknown",async()=>{const f=fixture();f.expire.mockRejectedValue(Error("network"));await expect(retireVerifiedBuilderCheckout(f)).rejects.toThrow("network");expect(f.release).not.toHaveBeenCalled();});
 it("does not claim success if another request changed the reservation",async()=>{const f=fixture();f.release.mockResolvedValue(false);expect(await retireVerifiedBuilderCheckout(f)).toBe(false);});
});
