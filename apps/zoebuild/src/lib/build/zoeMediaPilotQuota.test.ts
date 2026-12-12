import {describe,expect,it} from "vitest";
import {nextMediaJournalSlot} from "./zoeMediaPilotQuota";
describe("media journal ordinal, not a daily allowance",()=>{
  it("starts at one",()=>expect(nextMediaJournalSlot([])).toBe(1));
  it("allocates beyond every retired pilot limit",()=>expect(nextMediaJournalSlot(Array.from({length:125},(_,i)=>({dailySlot:i+1})))).toBe(126));
  it("does not recycle gaps",()=>expect(nextMediaJournalSlot([{dailySlot:20},{dailySlot:2}])).toBe(21));
  it("rejects invalid persisted ordinals",()=>{for(const dailySlot of [0,-1,1.5,NaN,2147483648])expect(()=>nextMediaJournalSlot([{dailySlot}])).toThrow("MEDIA_JOURNAL_SLOT_INVALID");});
  it("fails at the physical integer representation boundary",()=>expect(()=>nextMediaJournalSlot([{dailySlot:2147483647}])).toThrow("MEDIA_JOURNAL_SLOT_EXHAUSTED"));
});
