import {describe,it,expect} from "vitest";
import {CREDIT_REVIEW_FIELDS,parseCreditCatalogPolicy,sameCreditPackTerms,publicCreditPack} from "./zoeBuildAiCreditCatalogPolicy";
import {ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET as target} from "@zoeskoul/platform-server/ai-credits/math";
const pack={priceId:"price_verified",amountUsdMinor:500,creditUnits:"500000",processorFeeUpperBoundUsdNano:"750000000",evidenceRefs:Object.fromEntries(CREDIT_REVIEW_FIELDS.map((k,i)=>[k,`review-evidence-${i}`]))};
const policy=(packs:unknown[])=>({schemaVersion:1,conversionVersionId:target.conversion.versionId,packs});
describe("Admin reviewed credit purchase policy",()=>{
 it("accepts empty retired catalog and configurable safe offer",()=>{expect(parseCreditCatalogPolicy(policy([])).packs).toEqual([]);expect(publicCreditPack(parseCreditCatalogPolicy(policy([pack])).packs[0]!)).toEqual({priceId:pack.priceId,amountUsdMinor:500,creditUnits:"500000"});expect(parseCreditCatalogPolicy(policy([{...pack,priceId:"price_new",amountUsdMinor:1000,creditUnits:"800000"}])).packs).toHaveLength(1);});
 it("rejects negative economics, duplicate prices, fractional credit units and missing proof",()=>{for(const bad of [[{...pack,creditUnits:"2000000"}],[pack,pack],[{...pack,creditUnits:"500001"}],[{...pack,evidenceRefs:{}}],[{...pack,amountUsdMinor:499}],[{...pack,processorFeeUpperBoundUsdNano:"5000000000"}]])expect(()=>parseCreditCatalogPolicy(policy(bad))).toThrow("AI_CREDIT_CATALOG_POLICY_INVALID");});
 it("requires new price identity when terms change",()=>{expect(sameCreditPackTerms(pack,{...pack,creditUnits:"400000"})).toBe(false);expect(sameCreditPackTerms(pack,publicCreditPack(pack))).toBe(true);});
});
