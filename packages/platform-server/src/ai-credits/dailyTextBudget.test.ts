import {describe,it,expect,vi} from "vitest";
import {checkTextBudget,dailyTextSpend} from "./aiCreditLedger";
import {ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET as target} from "./creditMath";

const at=new Date("2026-12-27T00:00:00Z");
const limit="10000";
function fixture(used:string,isolation="read committed"){
  const query=vi.fn().mockResolvedValueOnce([{locked:1}])
    .mockResolvedValueOnce([{ms:BigInt(at.getTime()),isolation}]).mockResolvedValueOnce([{used}]);
  const tx={$queryRaw:query} as unknown as Parameters<typeof checkTextBudget>[0];
  return {query,tx};
}
describe("daily text budget",()=>{
  it("serializes before sampling the clock and counting every full hold",async()=>{
    const {query,tx}=fixture("5000");
    const check=vi.fn(()=>limit);
    expect(await checkTextBudget(tx,1n,target.conversion,check)).toEqual({createdAt:at});
    expect(check).toHaveBeenCalledWith(at);
    expect(query.mock.calls[0]![0].join("")).toContain("pg_advisory_xact_lock");
    expect(query.mock.calls[2]![0].join("")).toContain("maximumUnits");
    expect(query.mock.calls[2]![0].join("")).not.toContain("status");
    expect(query.mock.calls[2]!.slice(1)).toEqual([at.getTime(),at.getTime()+86400000]);
  });
  it("fails closed on exhaustion, rollback-prone snapshot isolation, bad data and unreadable ledger",async()=>{
    for(const [used,isolation] of [["5001","read committed"],["0","repeatable read"],["-1","read committed"]] as const)
      await expect(checkTextBudget(fixture(used,isolation).tx,1n,target.conversion,()=>limit)).rejects.toThrow("AI_BILLING_BUDGET_");
    await expect(dailyTextSpend({$queryRaw:vi.fn().mockRejectedValue(Error("ledger down"))},at)).rejects.toThrow("ledger down");
  });
  it("checks revocation without a configured cap",async()=>{
    const {tx,query}=fixture("0");
    await expect(checkTextBudget(tx,1n,target.conversion,()=>{throw Error("revoked");})).rejects.toThrow("revoked");
    expect(query).not.toHaveBeenCalled();
  });
});
