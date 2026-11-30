import {describe, expect, it, vi} from "vitest";
import {measureZoeAssistantPhase, startZoeAssistantPreflight} from "./zoeAssistantPerformance";

describe("assistant read overlap and timing", () => {
  it("starts the read before consumption and never repeats it", async () => {
    let release!: (value: number) => void;
    const read = vi.fn(() => new Promise<number>(resolve => { release = resolve; }));
    const consume = startZoeAssistantPreflight(read);
    await Promise.resolve();
    expect(read).toHaveBeenCalledTimes(1);
    release(42);
    await expect(consume()).resolves.toBe(42);
    await expect(consume()).resolves.toBe(42);
    expect(read).toHaveBeenCalledTimes(1);
  });
  it("captures a failed read before the durable write completes", async () => {
    const failure = new Error("context unavailable");
    const consume = startZoeAssistantPreflight(async () => { throw failure; });
    await new Promise(resolve => setTimeout(resolve, 0));
    await expect(consume()).rejects.toBe(failure);
  });
  it("captures synchronous read errors too", async () => {
    const consume = startZoeAssistantPreflight(() => { throw new Error("read failed"); });
    await expect(consume()).rejects.toThrow("read failed");
  });
  it("a failed persistence can abandon the preflight without an unhandled rejection", async () => {
    startZoeAssistantPreflight(async () => { throw new Error("abandoned"); });
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  it("logs only fixed timing metadata in development", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      const value = {private: "not logged"};
      await expect(measureZoeAssistantPhase("edit_transport", async () => value,
        {requestId: "request", stepIndex: 0})).resolves.toBe(value);
      const error = new Error("private error");
      await expect(measureZoeAssistantPhase("intent_transport", async () => { throw error; })).rejects.toBe(error);
      expect(info).toHaveBeenCalledTimes(2);
      expect(JSON.parse(info.mock.calls[0][1])).toEqual({phase:"edit_transport",requestId:"request",stepIndex:0,outcome:"resolved",elapsedMs:expect.any(Number)});
      expect(JSON.parse(info.mock.calls[1][1])).toEqual({phase:"intent_transport",outcome:"rejected",elapsedMs:expect.any(Number)});
    } finally {info.mockRestore();vi.unstubAllEnvs();}
  });
  it("does not log in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      await expect(measureZoeAssistantPhase("answer_transport", async () => 1)).resolves.toBe(1);
      expect(info).not.toHaveBeenCalled();
    } finally {info.mockRestore();vi.unstubAllEnvs();}
  });
});
