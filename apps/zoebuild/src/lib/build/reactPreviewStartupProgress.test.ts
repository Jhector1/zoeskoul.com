import {afterEach,describe,expect,it,vi} from "vitest";
import {observeNativePreviewProgress,parseNativePreviewProgress} from "./reactPreviewStartupProgress";
afterEach(()=>vi.useRealTimers());
describe("verified preview progress observer",()=>{
  it("rejects fabricated or browser-only percentages",()=>{
    for(const value of [1,42,80,90,100,null,"50",NaN])expect(parseNativePreviewProgress(value)).toBeNull();
    expect(parseNativePreviewProgress(35)).toBe(35);
  });
  it("only reports increasing observed milestones; stop cancels polling",async()=>{
    vi.useFakeTimers();
    const values=[10,35,35,20,100,75];
    const report=vi.fn();
    const fetchClient=vi.fn(async()=>Response.json({ok:true,percent:values.shift()}));
    const stop=observeNativePreviewProgress({fetchClient,path:"/progress",requestId:"attempt",sourceVersion:1,report});
    await vi.advanceTimersByTimeAsync(4499);
    expect(report.mock.calls).toEqual([[10],[35]]);
    await vi.advanceTimersByTimeAsync(1);
    expect(report.mock.calls).toEqual([[10],[35],[75]]);
    stop();
    const count=fetchClient.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchClient).toHaveBeenCalledTimes(count);
  });
  it("backs off while registration is pending, then reports real evidence",async()=>{
    vi.useFakeTimers();
    const report=vi.fn();
    const fetchClient=vi.fn()
      .mockResolvedValueOnce(Response.json({ok:true,percent:null},{status:202}))
      .mockResolvedValueOnce(Response.json({ok:true,percent:35}));
    const stop=observeNativePreviewProgress({fetchClient,path:"/progress",requestId:"attempt",sourceVersion:1,report});
    await vi.advanceTimersByTimeAsync(750);
    expect(report).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1499);expect(fetchClient).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);expect(report).toHaveBeenCalledExactlyOnceWith(35);
    stop();
  });
  it("ends optional telemetry after four consecutive transport failures",async()=>{
    vi.useFakeTimers();
    const report=vi.fn(),fetchClient=vi.fn(async()=>Response.json({ok:false},{status:503}));
    observeNativePreviewProgress({fetchClient,path:"/progress",requestId:"attempt",sourceVersion:1,report});
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchClient).toHaveBeenCalledTimes(4);
    expect(report).not.toHaveBeenCalled();
  });
});
