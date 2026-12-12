import {describe,it,expect} from "vitest";
import {matchesFreeCheckoutReservation,freeCheckoutOfferFor,type BuilderFreeCheckoutOffer} from "./v1FreeCheckoutUiPolicy";
const owner={userId:"free",customerId:"cus_test",attemptId:"attempt"};
const session={livemode:false,mode:"subscription",status:"open",payment_status:"unpaid",subscription:null,customer:owner.customerId,client_reference_id:owner.userId,metadata:{userId:owner.userId,checkoutAttemptId:owner.attemptId,billingProduct:"builder_ai",useTrial:"false",priceId:"price_basic"},line_items:{has_more:false,data:[{price:{id:"price_basic"},quantity:1}]}};
describe("Free checkout reservation presentation",()=>{
 it("accepts only verified open or expired unpaid sessions",()=>{
  expect(matchesFreeCheckoutReservation(session,owner)).toBe(true);
  expect(matchesFreeCheckoutReservation({...session,status:"expired"},owner)).toBe(true);
 });
 it.each([{livemode:true},{mode:"payment"},{status:"complete"},{status:null},{payment_status:"paid"},{subscription:"sub_other"},{customer:"cus_other"},{client_reference_id:"other"},{metadata:null},{metadata:{...session.metadata,userId:"other"}},{metadata:{...session.metadata,checkoutAttemptId:"other"}},{metadata:{...session.metadata,billingProduct:"learning"}},{metadata:{...session.metadata,useTrial:"true"}},{metadata:{...session.metadata,priceId:"price_other"}},{line_items:{...session.line_items,has_more:true}},{line_items:{has_more:false,data:[]}}])("rejects unverified session evidence %j",patch=>{
  expect(matchesFreeCheckoutReservation({...session,...patch},owner)).toBe(false);
 });
});
const offer:BuilderFreeCheckoutOffer={key:"basic",priceId:"price_basic",action:"choose"};
const input={offers:[offer],key:"basic" as const,verifiedMode:"test" as const,offerMode:"test" as const,subscriptionActive:false,returnPending:false,loading:false,unavailable:false};
describe("Free checkout UI admission",()=>{
 it("uses only the server-authorized plan and action",()=>{
  expect(freeCheckoutOfferFor(input)).toEqual(offer);
  expect(freeCheckoutOfferFor({...input,offers:[{...offer,action:"resume"}]})).toMatchObject({action:"resume"});
  expect(freeCheckoutOfferFor({...input,offers:[{...offer,action:"replace"}]})).toMatchObject({action:"replace"});
  expect(freeCheckoutOfferFor({...input,offers:[{...offer,action:"switch",pendingAttemptId:"old"}]})).toMatchObject({action:"switch"});
  expect(freeCheckoutOfferFor({...input,offers:[{...offer,action:"switch"}]})).toBeNull();
 });
 it.each([{offers:undefined},{offers:[]},{offers:[offer,offer]},{key:"intermediate" as const},{verifiedMode:"missing" as const},{verifiedMode:"live" as const},{offerMode:undefined},{subscriptionActive:true},{returnPending:true},{loading:true},{unavailable:true},{offers:[{...offer,priceId:"bad"}]}])("blocks unverified checkout option %j",patch=>{
  expect(freeCheckoutOfferFor({...input,...patch})).toBeNull();
 });
});

it("admits only matching live offers and live unpaid sessions",()=>{
 expect(freeCheckoutOfferFor({...input,verifiedMode:"live",offerMode:"live"})).toEqual(offer);
 expect(freeCheckoutOfferFor({...input,offerMode:"live"})).toBeNull();
 expect(matchesFreeCheckoutReservation({...session,livemode:true},owner,true)).toBe(true);
 expect(matchesFreeCheckoutReservation(session,owner,true)).toBe(false);
 expect(matchesFreeCheckoutReservation({...session,livemode:true,payment_status:"paid"},owner,true)).toBe(false);
});
