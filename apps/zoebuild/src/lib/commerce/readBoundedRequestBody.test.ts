import { describe, expect, it } from "vitest";
import { readBoundedRequestBody } from "./readBoundedRequestBody";

describe("bounded raw Stripe webhook request body", () => {
  it("preserves raw bytes for signature verification", async () => {
    const payload = new Uint8Array([0, 1, 128, 255, 65]);
    const response = await readBoundedRequestBody(
      new Request("https://example.test/hook", {
        method: "POST",
        body: payload,
      }),
      5,
    );
    expect([...response!]).toEqual([...payload]);
  });

  it("rejects a stream as soon as it exceeds the limit", async () => {
    let calls = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        calls += 1;
        controller.enqueue(new Uint8Array(4));
        if (calls > 10) controller.close();
      },
    });
    const request = new Request("https://example.test/hook", {
      method: "POST",
      body,
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    expect(await readBoundedRequestBody(request, 7)).toBeNull();
    expect(calls).toBeLessThan(11);
  });

  it("honors Content-Length as an early rejection only", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(6));
        controller.close();
      },
    });
    const req = new Request("https://example.test/hook", {
      method: "POST",
      body,
      duplex: "half",
      headers: { "content-length": "4" },
    } as RequestInit & { duplex: "half" });
    expect(await readBoundedRequestBody(req, 5)).toBeNull();

    const early = new Request("https://example.test/hook", {
      method: "POST",
      body: "ok",
      headers: { "content-length": "999" },
    });
    expect(await readBoundedRequestBody(early, 5)).toBeNull();
  });

  it("accepts exact-limit and empty payloads", async () => {
    const exact = await readBoundedRequestBody(
      new Request("https://example.test/hook", { method: "POST", body: "abc" }),
      3,
    );
    if (exact === null) {
      throw new Error("Exact-limit webhook payload must be accepted.");
    }
    expect(new TextDecoder().decode(exact)).toBe("abc");
    const empty = await readBoundedRequestBody(
      new Request("https://example.test/hook", { method: "POST" }),
      0,
    );
    expect(empty?.byteLength).toBe(0);
  });
});

describe("shared bounded response body",()=>{
  it("accepts exact bytes and rejects oversized response streams",async()=>{
    expect(await readBoundedRequestBody(new Response(new Uint8Array([1,2,3])),3)).toEqual(new Uint8Array([1,2,3]));
    expect(await readBoundedRequestBody(new Response("abcd"),3)).toBeNull();
  });
});


describe("shared reader failure and header semantics", () => {
  it("can defer header validation without bypassing the actual byte limit", async () => {
    const options = { ignoreContentLength: true };
    expect(await readBoundedRequestBody(new Response("abc", { headers: { "content-length": "99" } }), 3, options)).toEqual(new Uint8Array([97, 98, 99]));
    expect(await readBoundedRequestBody(new Response("abcd", { headers: { "content-length": "1" } }), 3, options)).toBeNull();
  });

  it("rejects overflow even if stream cancellation fails, and releases the lock", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(4)); },
      cancel() { throw new Error("cancel failed"); },
    });
    expect(await readBoundedRequestBody(new Response(body), 3)).toBeNull();
    expect(body.locked).toBe(false);
  });

  it("propagates stream errors and releases the lock", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.error(new Error("read failed")); },
    });
    await expect(readBoundedRequestBody(new Response(body), 3)).rejects.toThrow("read failed");
    expect(body.locked).toBe(false);
  });

  it("rejects invalid configured limits before reading", async () => {
    for (const max of [-1, 0.5, NaN, Infinity]) {
      await expect(readBoundedRequestBody(new Response("a"), max)).rejects.toThrow(RangeError);
    }
  });
});
