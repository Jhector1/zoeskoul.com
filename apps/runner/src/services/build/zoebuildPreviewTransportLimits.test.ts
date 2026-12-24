import { describe, expect, it } from "vitest";
import { ZOEBUILD_HOSTING_LIMITS, ZOEBUILD_RENDERER_LIMITS, ZOEBUILD_PREVIEW_TRANSPORT_LIMITS as limits } from "@zoeskoul/build-executor-contracts";
import { TANSTACK_PREVIEW_MAX_REQUEST_BYTES, TANSTACK_PREVIEW_MAX_RESPONSE_BYTES } from "./tanstackPreviewHttpBoundary";
import { TANSTACK_PREVIEW_HTTP_WORKER } from "./tanstackPreviewHttpWorker";
import { parseNativeApplicationHttpRequest } from "./tanstackNativeApplicationHttp";

describe("canonical private preview transport", () => {
  it("shares edge ingress and worker request/response budgets", () => {
    expect(limits.requestBytes).toBe(ZOEBUILD_HOSTING_LIMITS.previewRequestBytes);
    expect(TANSTACK_PREVIEW_MAX_REQUEST_BYTES).toBe(limits.requestBytes);
    expect(TANSTACK_PREVIEW_MAX_RESPONSE_BYTES).toBe(limits.responseBytes);
    expect(TANSTACK_PREVIEW_HTTP_WORKER).toContain(`MAX_REQUEST = ${limits.requestBytes}\n`);
    expect(TANSTACK_PREVIEW_HTTP_WORKER).toContain(`MAX_RESPONSE = ${limits.responseBytes}\n`);
    expect(TANSTACK_PREVIEW_HTTP_WORKER).toContain(`MAX_LINE = ${limits.requestFrameBytes}\n`);
    expect(TANSTACK_PREVIEW_HTTP_WORKER).toContain(`MAX_STATEFUL_BODY = ${ZOEBUILD_RENDERER_LIMITS.statefulRequestBodyBytes}\n`);
  });
  it("keeps room for encoded bodies in both worker frame budgets", () => {
    expect(limits.requestFrameBytes).toBeGreaterThan(Math.ceil(limits.requestBytes / 3) * 4);
    expect(limits.responseFrameBytes).toBeGreaterThan(Math.ceil(limits.responseBytes / 3) * 4);
  });
  it("enforces the same native request boundary", () => {
    const request = {operation:"native-application-http",path:"/upload",method:"POST",
      accept:"application/json",contentType:"application/octet-stream",cookie:"",range:"",
      host:"p-one.preview.test",origin:"https://p-one.preview.test",serverFn:false,
      bodyBase64:Buffer.alloc(limits.requestBytes).toString("base64")};
    expect(parseNativeApplicationHttpRequest(request).bodyBase64).toBe(request.bodyBase64);
    expect(() => parseNativeApplicationHttpRequest({
      ...request,bodyBase64:Buffer.alloc(limits.requestBytes + 1).toString("base64"),
    })).toThrow("NATIVE_APPLICATION_REQUEST_DENIED");
  });
});
