import { describe, expect, it } from "vitest";
import { PreviewStartCoordinator } from "./previewAdmissionPolicy.js";

describe("V12K12K12 runner preview resource admission", () => {
  it("serializes concurrent starts, including requests that fail", async () => {
    const q = new PreviewStartCoordinator(3, 1000);
    let finish!: () => void;
    const hold = new Promise<void>(r=>{finish=r});
    const order:string[]=[];
    const a = q.run(async()=>{order.push("a:start");await hold;order.push("a:end");return 1});
    const b = q.run(async()=>{order.push("b");throw new Error("failed")});
    const c = q.run(async()=>{order.push("c");return 3});
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(order).toEqual(["a:start"]);
    expect(q.snapshot()).toEqual({admitted:3,executing:1,waiting:2,limit:3,maxWaitMs:1000});
    finish();
    expect(await a).toBe(1);
    await expect(b).rejects.toThrow("failed");
    expect(await c).toBe(3);
    expect(order).toEqual(["a:start", "a:end", "b", "c"]);
    expect(q.snapshot()).toMatchObject({admitted:0,executing:0,waiting:0});
  });
  it("bounds queue size and does not start rejected work", async () => {
    const q = new PreviewStartCoordinator(1,1000);
    let finish!: () => void;
    const hold = new Promise<void>(r=>{finish=r});
    const active = q.run(async()=>{await hold});
    try { await expect(q.run(async()=>{throw new Error("must not run")})).rejects.toThrow("queue is full"); }
    finally {finish();await active;}
    await expect(q.run(async()=>"recovered")).resolves.toBe("recovered");
  });
});
