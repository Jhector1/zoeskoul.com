import {describe,it,expect,vi} from "vitest";
import {checkTextExposure,textExposureUsed} from "./aiCreditLedger";
import {ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET as target} from "./creditMath";

const at=new Date("2026-12-27T00:00:00Z");
const window={since:at,limitUsdNano:"10000"};
function fixture(used:string,isolation="read committed"){
  const query=vi.fn().mockResolvedValueOnce([{locked:1}])
    .mockResolvedValueOnce([{ms:BigInt(at.getTime()),isolation}]).mockResolvedValueOnce([{used}]);
  const tx={$queryRaw:query} as unknown as Parameters<typeof checkTextExposure>[0];
  return {query,tx};
}
describe("shared degraded exposure",()=>{
  it("serializes before sampling the clock and counting every full hold",async()=>{
    const {query,tx}=fixture("5000");
    const check=vi.fn(()=>window);
    expect(await checkTextExposure(tx,"price",1n,target.conversion,check)).toEqual({createdAt:at});
    expect(check).toHaveBeenCalledWith(at);
    expect(query.mock.calls[0]![0].join("")).toContain("pg_advisory_xact_lock");
    expect(query.mock.calls[2]![0].join("")).toContain("maximumUnits");
    expect(query.mock.calls[2]![0].join("")).not.toContain("status");
    expect(query.mock.calls[2]!.slice(1)).toEqual(["price",at.getTime()]);
  });
  it("fails closed on exhaustion, rollback-prone snapshot isolation, bad data and unreadable ledger",async()=>{
    for(const [used,isolation] of [["5001","read committed"],["0","repeatable read"],["-1","read committed"]] as const)
      await expect(checkTextExposure(fixture(used,isolation).tx,"p",1n,target.conversion,()=>window)).rejects.toThrow("AI_BILLING_EXPOSURE_");
    await expect(textExposureUsed({$queryRaw:vi.fn().mockRejectedValue(Error("ledger down"))},"p",at)).rejects.toThrow("ledger down");
  });
  it("checks revocation even outside a degraded window",async()=>{
    const {tx,query}=fixture("0");
    await expect(checkTextExposure(tx,"p",1n,target.conversion,()=>{throw Error("revoked");})).rejects.toThrow("revoked");
    expect(query).toHaveBeenCalledTimes(2);
  });
});
