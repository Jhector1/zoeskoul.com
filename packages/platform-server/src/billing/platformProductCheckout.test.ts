import {describe,it,expect} from "vitest";
import {classifyLegacyCheckout} from "./platformProductCheckout";
const attemptId="b9f752ae-80dd-43a5-83ca-3aa32f0528b1";
const env={STRIPE_PRICE_MONTHLY_ID:"price_learn",ZOEBUILD_AI_STRIPE_PRICE_IDS:"price_build",ZOEBUILD_AI_STRIPE_PRODUCT_IDS:"prod_build"};
const session={mode:"subscription",status:"open",livemode:true,customer:"cus_test",client_reference_id:"user",metadata:{userId:"user",checkoutAttemptId:attemptId,priceId:"price_learn"},line_items:{has_more:false,data:[{quantity:1,price:{id:"price_learn",product:"prod_learn"}}]}};
const base={userId:"user",customer:"cus_test",attemptId,livemode:true,env};
describe("product checkout legacy classification",()=>{
 it("verifies old learning and Builder sessions by exact provider evidence",()=>{
  expect(classifyLegacyCheckout({...base,sessions:[session]})).toBe("learning");
  expect(classifyLegacyCheckout({...base,sessions:[{...session,metadata:{...session.metadata,billingProduct:"builder_ai",priceId:"price_build"},line_items:{has_more:false,data:[{quantity:1,price:{id:"price_build",product:"prod_build"}}]}}]})).toBe("builder_ai");
 });
 it("never guesses absent, ambiguous, crossed or unverified product intent",()=>{
  for(const sessions of [[],[session,session],[{...session,customer:"cus_other"}],[{...session,livemode:false}],[{...session,client_reference_id:"other"}],[{...session,metadata:{...session.metadata,billingProduct:"builder_ai"} }],[{...session,line_items:{...session.line_items,has_more:true}}],[{...session,mode:"payment"}]])expect(classifyLegacyCheckout({...base,sessions})).toBeNull();
 });
});
