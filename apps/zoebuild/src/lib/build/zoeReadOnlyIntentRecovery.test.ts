import {expect,it,vi} from "vitest";
import {retryZoeReadOnlyIntent} from "@zoeskoul/ai-core/intentRecovery";
it("recovers a transient transport and invalid classification before routing once",async()=>{
 const classify=vi.fn().mockRejectedValueOnce(new Error("network")).mockRejectedValueOnce(new SyntaxError()).mockResolvedValueOnce("edit");
 const authorize=vi.fn(async()=>{}),sleep=vi.fn(async(_ms:number)=>{});
 expect(await retryZoeReadOnlyIntent({classify,authorize,sleep})).toBe("edit");
 expect(classify).toHaveBeenCalledTimes(3);expect(authorize).toHaveBeenCalledTimes(4);expect(sleep.mock.calls).toEqual([[250],[500]]);
});
it("does not retry or dispatch after an authority fence fails",async()=>{
 const classify=vi.fn().mockRejectedValueOnce(new Error("network"));
 const authorize=vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("revoked"));
 await expect(retryZoeReadOnlyIntent({classify,authorize,sleep:async()=>{}})).rejects.toThrow("revoked");expect(classify).toHaveBeenCalledTimes(1);
});
it("bounds persistent failure and never manufactures an intent",async()=>{
 const classify=vi.fn().mockRejectedValue(new Error("unavailable"));
 await expect(retryZoeReadOnlyIntent({classify,authorize:async()=>{},sleep:async()=>{}})).rejects.toThrow("unavailable");expect(classify).toHaveBeenCalledTimes(3);
});
it("only schedules durable continuation after retry exhaustion, not revoked authority",async()=>{
 const onExhausted=vi.fn(),classify=vi.fn().mockRejectedValue(new Error("network"));
 await expect(retryZoeReadOnlyIntent({classify,authorize:async()=>{},sleep:async()=>{},shouldRetry:()=>true,onExhausted})).rejects.toThrow("network");
 expect(onExhausted).toHaveBeenCalledTimes(1);
 onExhausted.mockClear();classify.mockClear();
 await expect(retryZoeReadOnlyIntent({classify,authorize:async()=>{},sleep:async()=>{},shouldRetry:()=>false,onExhausted})).rejects.toThrow("network");
 expect(onExhausted).not.toHaveBeenCalled();expect(classify).toHaveBeenCalledTimes(1);
});
