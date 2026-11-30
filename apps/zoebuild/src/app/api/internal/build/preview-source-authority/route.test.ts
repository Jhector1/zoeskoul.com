import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attestCurrentTanstackSavedPreviewSource, readCurrentDetachedTanstackSavedPreviewMedia } from "@/lib/build/reactPreviewSourceAttestationServer";
import { POST } from "./route";

vi.mock("@/lib/build/reactPreviewSourceAttestationServer", () => ({
  attestCurrentTanstackSavedPreviewSource: vi.fn(),
  readCurrentDetachedTanstackSavedPreviewMedia: vi.fn(),
}));

const secret = "t".repeat(40);
const makeRequest = (options: {key?:string; body?:string; size?:string}={}) =>
  new Request("http://localhost/api/internal/build/preview-source-authority", {
    method:"POST", headers: {
      "x-zoebuild-preview-authority":options.key ?? secret,
      ...(options.size ? {"content-length": options.size} : {}),
    },
    body: options.body ?? JSON.stringify({ actorKey:"u:" + "a".repeat(64), request:{sourceVersion:8} }),
  });

beforeEach(() => {
  vi.stubEnv("ZOEBUILD_PREVIEW_AUTHORITY_ENABLED", "true");
  vi.stubEnv("ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET", secret);
  vi.mocked(attestCurrentTanstackSavedPreviewSource).mockResolvedValue(true);
});
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

describe("Phase 4B private authority endpoint is fail-closed", () => {
  it("stays unavailable when the feature flag is absent", async () => {
    vi.stubEnv("ZOEBUILD_PREVIEW_AUTHORITY_ENABLED", "false");
    const res = await POST(makeRequest());
    expect(res.status).toBe(503);
    expect(attestCurrentTanstackSavedPreviewSource).not.toHaveBeenCalled();
  });
  it("rejects an invalid secret without querying saved source", async () => {
    expect((await POST(makeRequest({key:"wrong"}))).status).toBe(403);
    expect(attestCurrentTanstackSavedPreviewSource).not.toHaveBeenCalled();
  });
  it("checks saved-source authority, returning only a boolean", async () => {
    const res = await POST(makeRequest());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ok:true});
    expect(attestCurrentTanstackSavedPreviewSource).toHaveBeenCalledOnce();
  });
  it("returns conflict on rejected source and 503 on database failure", async () => {
    vi.mocked(attestCurrentTanstackSavedPreviewSource).mockResolvedValueOnce(false);
    expect((await POST(makeRequest())).status).toBe(409);
    vi.mocked(attestCurrentTanstackSavedPreviewSource).mockRejectedValueOnce(new Error("db down"));
    expect((await POST(makeRequest())).status).toBe(503);
  });
  it("rejects oversized and invalid request bodies", async () => {
    expect((await POST(makeRequest({size:String(9*1024*1024)}))).status).toBe(413);
    expect((await POST(makeRequest({body:"invalid json"}))).status).toBe(400);
    expect((await POST(makeRequest({body:JSON.stringify({actorKey:"actor"})}))).status).toBe(400);
    expect(attestCurrentTanstackSavedPreviewSource).not.toHaveBeenCalled();
  });
});

describe("Private detached media read operation",()=>{
  const body=JSON.stringify({actorKey:"u:"+"a".repeat(64),request:{sourceVersion:8},detachedMedia:"read"});
  it("requires both feature flags and the existing service secret",async()=>{
    vi.stubEnv("ZOEBUILD_DETACHED_MEDIA_AUTHORITY_ENABLED","false");
    expect((await POST(makeRequest({body}))).status).toBe(503);
    vi.stubEnv("ZOEBUILD_DETACHED_MEDIA_AUTHORITY_ENABLED","true");
    expect((await POST(makeRequest({body,key:"wrong"}))).status).toBe(403);
    expect(readCurrentDetachedTanstackSavedPreviewMedia).not.toHaveBeenCalled();
  });
  it("re-attests through the same verifier without returning binary bytes",async()=>{
    vi.stubEnv("ZOEBUILD_DETACHED_MEDIA_AUTHORITY_ENABLED","true");
    const attestBody=body.replace('"read"','"attest"');
    vi.mocked(readCurrentDetachedTanstackSavedPreviewMedia).mockResolvedValueOnce(Uint8Array.of(1,2,3));
    const response=await POST(makeRequest({body:attestBody}));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ok:true});
    expect(readCurrentDetachedTanstackSavedPreviewMedia).toHaveBeenCalledOnce();
    vi.mocked(readCurrentDetachedTanstackSavedPreviewMedia).mockResolvedValueOnce(null);
    expect((await POST(makeRequest({body:attestBody}))).status).toBe(409);
    vi.stubEnv("ZOEBUILD_DETACHED_MEDIA_AUTHORITY_ENABLED","false");
    expect((await POST(makeRequest({body:attestBody}))).status).toBe(503);
  });
  it("returns bounded raw bytes or a fail-closed conflict",async()=>{
    vi.stubEnv("ZOEBUILD_DETACHED_MEDIA_AUTHORITY_ENABLED","true");
    vi.mocked(readCurrentDetachedTanstackSavedPreviewMedia).mockResolvedValueOnce(Uint8Array.of(1,2,3));
    const response=await POST(makeRequest({body}));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/octet-stream");
    expect(response.headers.get("content-length")).toBe("3");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([1,2,3]);
    vi.mocked(readCurrentDetachedTanstackSavedPreviewMedia).mockResolvedValueOnce(null);
    expect((await POST(makeRequest({body}))).status).toBe(409);
  });
});


describe("Detached authority development diagnostics", () => {
  it("reports fixed failure stages without logging caller data", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("ZOEBUILD_DETACHED_MEDIA_AUTHORITY_ENABLED", "true");
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      vi.mocked(readCurrentDetachedTanstackSavedPreviewMedia).mockImplementationOnce(async input => {
        input.reportStage?.("head_recheck");
        return null;
      });
      const response = await POST(makeRequest({body:JSON.stringify({actorKey:"private-actor",request:{privateSource:"never-log-this"},detachedMedia:"attest"})}));
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ok:false});
      expect(log).toHaveBeenCalledOnce();
      const [tag, payload] = log.mock.calls[0]!;
      expect(tag).toBe("[ZOE-SOURCE-AUTHORITY]");
      expect(JSON.parse(String(payload))).toMatchObject({mode:"attest",stage:"head_recheck",status:409,mediaBytes:null});
      expect(String(payload)).not.toContain("never-log-this");
      expect(String(payload)).not.toContain("private-actor");
      expect(String(payload)).not.toContain(secret);
    } finally { log.mockRestore(); }
  });
});
