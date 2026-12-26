import { BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES } from "@zoeskoul/build-executor-contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attestCurrentTanstackSavedPreviewSource, readCurrentDetachedTanstackSavedPreviewMedia } from "@/lib/build/reactPreviewSourceAttestationServer";
import { handlePrivateRunnerAuthority as POST } from "@/lib/build/privateRunnerAuthority";
import {POST as frontendPOST} from "./route";
import { resolveStandaloneDatabaseRuntimeAuthority, StandaloneDatabaseRuntimeAuthorityUnavailable } from "@/lib/build/standaloneDatabaseRuntimeAuthority";
vi.mock("@/lib/build/standaloneDatabaseRuntimeAuthority",()=>({resolveStandaloneDatabaseRuntimeAuthority:vi.fn(),StandaloneDatabaseRuntimeAuthorityUnavailable:class extends Error{}}));

vi.mock("@/lib/build/reactPreviewSourceAttestationServer", () => ({
  attestCurrentTanstackSavedPreviewSource: vi.fn(),
  readCurrentDetachedTanstackSavedPreviewMedia: vi.fn(),
}));

import { resolveStandaloneVerificationDatabaseAuthority } from "@/lib/build/standaloneVerificationDatabaseAuthority";
vi.mock("@/lib/build/standaloneVerificationDatabaseAuthority",()=>({resolveStandaloneVerificationDatabaseAuthority:vi.fn()}));

import { resolveStandaloneDevelopmentMigrationAuthority } from "@/lib/build/standaloneDevelopmentMigrationAuthority";
vi.mock("@/lib/build/standaloneDevelopmentMigrationAuthority",()=>({resolveStandaloneDevelopmentMigrationAuthority:vi.fn()}));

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
  vi.stubEnv("ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET", secret);
  vi.mocked(attestCurrentTanstackSavedPreviewSource).mockResolvedValue(true);
});
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

describe("Phase 4B private authority endpoint is fail-closed", () => {
  it("stays unavailable without configured service credentials", async () => {
    vi.stubEnv("ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET", "");
    const res = await POST(makeRequest());
    expect(res.status).toBe(403);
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
    expect((await POST(makeRequest({size:String(BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES + 1)}))).status).toBe(413);
    expect((await POST(makeRequest({body:"invalid json"}))).status).toBe(400);
    expect((await POST(makeRequest({body:JSON.stringify({actorKey:"actor"})}))).status).toBe(400);
    expect(attestCurrentTanstackSavedPreviewSource).not.toHaveBeenCalled();
  });
});

describe("Private detached media read operation",()=>{
  const body=JSON.stringify({actorKey:"u:"+"a".repeat(64),request:{sourceVersion:8},detachedMedia:"read"});
  it("requires the existing service secret",async()=>{
    expect((await POST(makeRequest({body,key:"wrong"}))).status).toBe(403);
    expect(readCurrentDetachedTanstackSavedPreviewMedia).not.toHaveBeenCalled();
  });
  it("re-attests through the same verifier without returning binary bytes",async()=>{
    const attestBody=body.replace('"read"','"attest"');
    vi.mocked(readCurrentDetachedTanstackSavedPreviewMedia).mockResolvedValueOnce(Uint8Array.of(1,2,3));
    const response=await POST(makeRequest({body:attestBody}));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ok:true});
    expect(readCurrentDetachedTanstackSavedPreviewMedia).toHaveBeenCalledOnce();
    vi.mocked(readCurrentDetachedTanstackSavedPreviewMedia).mockResolvedValueOnce(null);
    expect((await POST(makeRequest({body:attestBody}))).status).toBe(409);
    vi.mocked(readCurrentDetachedTanstackSavedPreviewMedia).mockResolvedValueOnce(Uint8Array.of(1,2,3));
    expect((await POST(makeRequest({body:attestBody}))).status).toBe(200);
  });
  it("returns bounded raw bytes or a fail-closed conflict",async()=>{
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

describe("Private database runtime operation",()=>{
  const body=JSON.stringify({databaseRuntime:{action:"resolve",actorKey:"u:"+"a".repeat(64),projectId:"project-1",sourceVersion:8}});
  it("denies missing service identity before reading any credentials",async()=>{
    expect((await POST(makeRequest({body,key:"wrong"}))).status).toBe(403);
    expect(resolveStandaloneDatabaseRuntimeAuthority).not.toHaveBeenCalled();
    vi.stubEnv("ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET", "short");
    expect((await POST(makeRequest({body}))).status).toBe(403);
    expect(resolveStandaloneDatabaseRuntimeAuthority).not.toHaveBeenCalled();
  });
  it("returns only the scoped service result, uncached, and preserves denial",async()=>{
    vi.mocked(resolveStandaloneDatabaseRuntimeAuthority).mockResolvedValueOnce({ok:true});
    const response=await POST(makeRequest({body}));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ok:true});
    expect(response.headers.get("cache-control")).toContain("no-store");
    vi.mocked(resolveStandaloneDatabaseRuntimeAuthority).mockResolvedValueOnce(null);
    const denied=await POST(makeRequest({body}));
    expect(denied.status).toBe(409);
    expect(await denied.json()).toEqual({ok:false,code:"APP_DATABASE_RUNTIME_AUTHORITY_DENIED"});
  });
  it("distinguishes a failed authority observation from binding revocation",async()=>{
    vi.mocked(resolveStandaloneDatabaseRuntimeAuthority).mockRejectedValueOnce(new StandaloneDatabaseRuntimeAuthorityUnavailable());
    const response=await POST(makeRequest({body:JSON.stringify({databaseRuntime:{action:"authorize",actorKey:"u:"+"a".repeat(64),projectId:"project-1",sourceVersion:8,bindingFingerprint:"a".repeat(64)}})}));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ok:false});
  });
});

describe("Private verification database authority dispatch",()=>{
  const input={action:"resolve",projectId:"pilot-project",sourceVersion:2,attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:"a".repeat(64),actorKey:"u:"+"b".repeat(64)};
  const body=JSON.stringify({databaseVerification:input});
  it("requires the existing service secret before dispatch",async()=>{
    expect((await POST(makeRequest({body,key:"wrong"}))).status).toBe(403);
    expect(resolveStandaloneVerificationDatabaseAuthority).not.toHaveBeenCalled();
  });
  it("dispatches only the exact envelope and does not cache grants",async()=>{
    vi.mocked(resolveStandaloneVerificationDatabaseAuthority).mockResolvedValueOnce({ok:true});
    const response=await POST(makeRequest({body}));
    expect(response.status).toBe(200);expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ok:true});
    expect(resolveStandaloneVerificationDatabaseAuthority).toHaveBeenCalledWith(input);
    expect((await POST(makeRequest({body:JSON.stringify({databaseVerification:input,extra:true})}))).status).toBe(400);
    expect(resolveStandaloneVerificationDatabaseAuthority).toHaveBeenCalledTimes(1);
  });
  it("fails closed on denied scope",async()=>{
    vi.mocked(resolveStandaloneVerificationDatabaseAuthority).mockResolvedValueOnce(null);
    expect((await POST(makeRequest({body}))).status).toBe(409);
  });
});


describe("Initial development migration private service authority",()=>{
 const body=JSON.stringify({databaseDevelopmentMigration:{ticket:"opaque"}});
 it("does not invoke authority without the service secret",async()=>{
  expect((await POST(makeRequest({body,key:"wrong"}))).status).toBe(403);
  expect(resolveStandaloneDevelopmentMigrationAuthority).not.toHaveBeenCalled();
 });
 it("rejects missing tickets, preserves no-store and keeps reply private",async()=>{
  vi.mocked(resolveStandaloneDevelopmentMigrationAuthority).mockResolvedValueOnce(null).mockResolvedValueOnce({ok:true});
  expect((await POST(makeRequest({body}))).status).toBe(409);
  const response=await POST(makeRequest({body}));
  expect(response.status).toBe(200);expect(await response.json()).toEqual({ok:true});expect(response.headers.get("cache-control")).toContain("no-store");
  expect(resolveStandaloneDevelopmentMigrationAuthority).toHaveBeenCalledWith({ticket:"opaque"});
 });
});

it("never accepts private authority at the frontend boundary",async()=>{expect((await frontendPOST()).status).toBe(403);expect(attestCurrentTanstackSavedPreviewSource).not.toHaveBeenCalled();});

const storageReport=vi.hoisted(()=>vi.fn());
const verifySchema=vi.hoisted(()=>vi.fn());
vi.mock("@/lib/build/managedBinaryResource",()=>({recordPreviewStorage:storageReport,verifyStorageMeasurementSchema:verifySchema}));
it("proves migrated storage protocol on the private listener only",async()=>{
 const body=JSON.stringify({previewStorage:{probe:"v1"}});
 expect((await POST(makeRequest({body,key:"old"}))).status).toBe(403);
 expect(verifySchema).not.toHaveBeenCalled();
 verifySchema.mockRejectedValueOnce(Error("missing column")).mockResolvedValueOnce(undefined);
 expect((await POST(makeRequest({body}))).status).toBe(409);
 expect(await (await POST(makeRequest({body}))).json()).toEqual({ok:true,previewStorage:"v1"});
 expect(storageReport).not.toHaveBeenCalled();
});
it("accepts legacy source checks and binds storage acknowledgement to committed measurements",async()=>{
 const previewStorage={actorKey:"u:"+"a".repeat(64),buildProjectId:"project",sourceVersion:1,
   bytes:0,pendingBytes:1234,observedAt:Date.now(),admit:true};
 const body=JSON.stringify({previewStorage});
 expect((await POST(makeRequest({body,key:"wrong"}))).status).toBe(403);
 expect(storageReport).not.toHaveBeenCalled();
 storageReport.mockRejectedValueOnce(Error("quota")).mockResolvedValueOnce(true);
 expect((await POST(makeRequest({body}))).status).toBe(409);
 expect(await (await POST(makeRequest({body}))).json()).toEqual({ok:true,previewStorageObservedAt:previewStorage.observedAt});
 expect(storageReport).toHaveBeenCalledWith(previewStorage);
 expect((await POST(makeRequest())).status).toBe(200);
});

it.each([
 ["RESOURCE_DATABASE_MEASUREMENT_UNAVAILABLE","PREVIEW_STORAGE_DATABASE_UNAVAILABLE"],
 ["RESOURCE_STORAGE_MEASUREMENT_REQUIRED","PREVIEW_STORAGE_MEASUREMENT_REQUIRED"],
 ["RESOURCE_METERING_UNAVAILABLE","PREVIEW_STORAGE_ACCOUNT_UNAVAILABLE"],
 ["RESOURCE_INVALID_MEASUREMENT","PREVIEW_STORAGE_INVALID_MEASUREMENT"],
 ["NATIVE_STORAGE_DUPLICATE_RESERVATION","PREVIEW_STORAGE_INVENTORY_UNAVAILABLE"],
 ["SQL error /private/details","PREVIEW_STORAGE_AUTHORITY_UNAVAILABLE"],
])("only transmits the bounded rejection for %s",async(reason,code)=>{
 storageReport.mockRejectedValueOnce(Error(reason));
 const response=await POST(makeRequest({body:JSON.stringify({previewStorage:{admit:true}})}));
 expect(response.status).toBe(409);
 expect(response.headers.get("cache-control")).toContain("no-store");
 expect(await response.json()).toEqual({ok:false,code});
});
