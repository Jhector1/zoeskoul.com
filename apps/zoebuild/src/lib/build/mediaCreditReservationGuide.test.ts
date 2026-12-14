import {describe,expect,it} from "vitest";
import {mediaCreditReservationGuide} from "./mediaCreditReservationGuide";
import {resolveReviewedMediaQuote} from "./reviewedMediaPricing";
import {IMAGE_BUDGET_MODEL,VIDEO_BUDGET_MODEL} from "./mediaGenerationBudget";
const at=new Date("2026-12-14T12:00:00Z");
describe("customer media reservation guide",()=>{
  it("shows current exact image holds, not final charges",()=>{
    expect(mediaCreditReservationGuide(at)?.images).toEqual([
      {quality:"low",newUnits:"20000",referenceUnits:"40000"},
      {quality:"medium",newUnits:"40000",referenceUnits:"60000"},
      {quality:"high",newUnits:"100000",referenceUnits:"120000"},
    ]);
  });
  it("matches the actual reviewed quote for every supported image shape",()=>{
    const guide=mediaCreditReservationGuide(at)!;
    for(const row of guide.images)for(const aspectRatio of ["1:1","3:2","2:3"] as const)for(const background of ["opaque","transparent"] as const)for(const hasReference of [false,true]){
      expect(hasReference?row.referenceUnits:row.newUnits).toBe(resolveReviewedMediaQuote({kind:"image",provider:"openai",model:IMAGE_BUDGET_MODEL,aspectRatio,background,quality:row.quality,hasReference},at).maximumUnits);
    }
  });
  it("matches both orientations and every video duration, resolution and reference mode",()=>{
    const guide=mediaCreditReservationGuide(at)!;
    expect(guide.videos).toHaveLength(4);
    for(const row of guide.videos)for(const aspectRatio of ["16:9","9:16"] as const)for(const hasReference of [false,true]){
      expect(hasReference?row.referenceUnits:row.newUnits).toBe(resolveReviewedMediaQuote({kind:"video",provider:"gemini",model:VIDEO_BUDGET_MODEL,aspectRatio,durationSeconds:row.durationSeconds,resolution:row.resolution,hasReference},at).maximumUnits);
    }
  });
  it("does not invent fallback prices when no reviewed quote is available",()=>{
    expect(mediaCreditReservationGuide(new Date("2026-01-01"))).toBeNull();
    expect(mediaCreditReservationGuide(new Date(NaN))).toBeNull();
  });
});
