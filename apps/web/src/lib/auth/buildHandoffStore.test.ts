import { beforeEach, describe, expect, it, vi } from "vitest";
import { isAppSessionResponse } from "@zoeskoul/api-contracts";

const mocks = vi.hoisted(() => {
  const keys = new Map<string, string>();
  const authorityEpochs=new Map<string,string>();
  let epochCounter=0;
  const nextEpoch=()=>`12345678-1234-4234-8234-${String(++epochCounter).padStart(12,"0")}`;
  const authorities=new Map<string,{userId:string;epoch:string;revoked:boolean}>();
  const authority={
    async ensureGenerationAuthorityEpoch(_client:unknown,userId:string){if(!authorityEpochs.has(userId))authorityEpochs.set(userId,nextEpoch());return authorityEpochs.get(userId)!;},
    async registerGenerationAuthority(_client:unknown,input:{userId:string;sessionHash:string;epoch:string}){
      if(input.epoch!==authorityEpochs.get(input.userId)||authorities.has(input.sessionHash))return false;
      authorities.set(input.sessionHash,{userId:input.userId,epoch:input.epoch,revoked:false});return true;
    },
    async readGenerationAuthority(_client:unknown,input:{userId:string;sessionHash:string}){
      const a=authorities.get(input.sessionHash);if(!a)return "missing";
      return a.userId===input.userId&&!a.revoked&&a.epoch===authorityEpochs.get(a.userId)?"active":"revoked";
    },
    async revokeGenerationSessionAuthority(_client:unknown,hash:string){const a=authorities.get(hash);if(a)a.revoked=true;},
    async revokeUserGenerationAuthority(_client:unknown,id:string){authorityEpochs.set(id,nextEpoch());},
  };
  const userSets = new Map<string, Set<string>>();
  const expiries = new Map<string, number>();
  const redis = {
    async set(key: string, value: string) {
      if (keys.has(key)) return null;
      keys.set(key, value); return "OK";
    },
    async getdel(key: string) { const value = keys.get(key) ?? null; keys.delete(key); return value; },
    async get(key: string) { return keys.get(key) ?? null; },
    async del(...names: string[]) { for (const name of names) keys.delete(name); return names.length; },
    async sadd(key: string, value: string) { const set = userSets.get(key) ?? new Set<string>(); set.add(value); userSets.set(key, set); return 1; },
    async expire(key: string, seconds: number) { expiries.set(key, seconds); return 1; },
    async eval(_source: string, count: number, sessionKey: string, userKey: string,
      epochKey: string, hash: string, userId: string, seconds: number) {
      if (count !== 3) return 0;
      const raw = keys.get(sessionKey);
      if (!raw) return 0;
      const record = JSON.parse(raw) as { userId: string; epoch: string };
      if (record.userId !== userId || record.epoch !== (keys.get(epochKey) ?? "0") ||
          !userSets.get(userKey)?.has(hash)) return 0;
      expiries.set(sessionKey, seconds);
      expiries.set(userKey, seconds + 60);
      return 1;
    },
    async incr(key: string) { const next = Number(keys.get(key) || 0) + 1; keys.set(key, String(next)); return next; },
    async srem(key: string, value: string) { userSets.get(key)?.delete(value); return 1; },
    async smembers(key: string) { return [...(userSets.get(key) ?? [])]; },
  };
  return { keys, userSets, expiries, redis, findUnique: vi.fn(),authority,authorityEpochs,authorities };
});
vi.mock("server-only", () => ({}));
vi.mock("@zoeskoul/db/zoe-generation-authority",()=>mocks.authority);
vi.mock("./buildHandoffRedis", () => ({ getBuildHandoffRedisReady: async () => mocks.redis }));
vi.mock("@/lib/prisma", () => ({ prisma: { user: { findUnique: mocks.findUnique },
  zoeBuildGenerationSessionAuthority: {findUnique: ({where}:{where:{sessionHash:string}}) => mocks.authorities.get(where.sessionHash)} } }));
vi.mock("@/lib/access/roleCapabilities", () => ({
  resolveRoleCapabilities: (roles: string[]) => ({ appRoles: roles, capabilities: ["student:access"] }),
}));
import {
  builderLogoutAuthority, exchangeBuildHandoff, issueBuildHandoff, readBuildHandoffSession,
  renewBuildHandoffSession, revokeBuildHandoffSession, revokeUserBuildSessions,
} from "./buildHandoffStore";
import { BUILD_SESSION_SECONDS, randomOpaque, sha256 } from "./buildHandoffProtocol";

describe("one-use website handoff and revocable builder session", () => {
  beforeEach(() => {
    mocks.keys.clear(); mocks.userSets.clear(); mocks.expiries.clear(); mocks.findUnique.mockReset();
    mocks.authorities.clear();mocks.authorityEpochs.clear();
    mocks.findUnique.mockImplementation(async (args: { select: { roles?: boolean } }) =>
      args.select.roles ? { id: "user-1", email: null, name: "User", image: null, roles: ["student"], onboardingProfile: null } : { id: "user-1" });
  });
  it("consumes a ticket atomically, rejects replay, and returns live account permissions", async () => {
    const state = sha256(randomOpaque());
    const ticket = await issueBuildHandoff({ userId: "user-1", state });
    expect(mocks.keys.size).toBe(2); // rate limiter + one hashed ticket
    const sessionHash = sha256(randomOpaque());
    expect(await exchangeBuildHandoff({ ticket, state, sessionHash })).toBe(true);
    expect(await exchangeBuildHandoff({ ticket, state, sessionHash: sha256(randomOpaque()) })).toBe(false);
    const session = await readBuildHandoffSession(sessionHash);
    expect(session.authenticated).toBe(true);
    expect(isAppSessionResponse(session)).toBe(true);
    if (session.authenticated) {
      expect(session.user.id).toBe("user-1");
      expect(session.onboarding).toEqual({ status: "not_started", version: 1, learnerDepartments: [], teacherDepartments: [] });
    }
  });
  it("keeps the logout binding and immutable originating epoch private across exchange and renewal", async () => {
    const state = sha256(randomOpaque()), sessionHash = sha256(randomOpaque()), binding = sha256(randomOpaque());
    const epoch = await mocks.authority.ensureGenerationAuthorityEpoch(null,"user-1");
    const ticket = await issueBuildHandoff({userId:"user-1", state, expectedGenerationEpoch:epoch, logoutBinding:binding});
    expect(await exchangeBuildHandoff({ticket, state, sessionHash})).toBe(true);
    expect(JSON.stringify(await renewBuildHandoffSession(sessionHash))).not.toContain(binding);
    expect(await builderLogoutAuthority(sessionHash)).toEqual({userId:"user-1", epoch, binding});
    await mocks.authority.revokeUserGenerationAuthority(null, "user-1");
    expect(await builderLogoutAuthority(sessionHash)).toBeNull();
  });
  it("projects live onboarding for the Redis-authorized identity on read and renewal", async () => {
    const state = sha256(randomOpaque());
    const ticket = await issueBuildHandoff({ userId: "user-1", state });
    const hash = sha256(randomOpaque());
    expect(await exchangeBuildHandoff({ ticket, state, sessionHash: hash })).toBe(true);
    const profile = { version: 2, completedAt: null, skippedAt: null, departments: [
      { departmentKey: "z", context: "learner" },
      { departmentKey: "a", context: "learner" },
      { departmentKey: "t", context: "teacher" },
    ] };
    mocks.findUnique.mockResolvedValue({ id: "user-1", email: null, name: "User", image: null, roles: ["student"], onboardingProfile: profile });
    const session = await readBuildHandoffSession(hash);
    expect(isAppSessionResponse(session)).toBe(true);
    expect(session.onboarding).toEqual({ status: "in_progress", version: 2, learnerDepartments: ["a", "z"], teacherDepartments: ["t"] });
    expect(mocks.findUnique).toHaveBeenLastCalledWith(expect.objectContaining({ where: { id: "user-1" } }));
    mocks.findUnique.mockResolvedValue({ id: "user-1", email: null, name: "User", image: null, roles: ["student"], onboardingProfile: { ...profile, skippedAt: new Date() } });
    const renewed = await renewBuildHandoffSession(hash);
    expect(isAppSessionResponse(renewed)).toBe(true);
    expect(renewed.onboarding).toEqual({ status: "completed", version: 2, learnerDepartments: ["a", "z"], teacherDepartments: ["t"] });
  });
  it("rejects a central session from the pre-logout epoch before issuing another Builder ticket",async()=>{
    const epoch=await mocks.authority.ensureGenerationAuthorityEpoch(null,"user-1");
    await revokeUserBuildSessions("user-1");
    await expect(issueBuildHandoff({userId:"user-1",state:sha256(randomOpaque()),expectedGenerationEpoch:epoch})).rejects.toThrow("Handoff account unavailable");
    expect([...mocks.keys.keys()].some(key=>key.includes(":ticket:"))).toBe(false);
  });
  it("rejects a mismatched state and burns the ticket", async () => {
    const state = sha256(randomOpaque());
    const ticket = await issueBuildHandoff({ userId: "user-1", state });
    const sessionHash = sha256(randomOpaque());
    expect(await exchangeBuildHandoff({ ticket, state: sha256(randomOpaque()), sessionHash })).toBe(false);
    expect(await exchangeBuildHandoff({ ticket, state, sessionHash })).toBe(false);
  });
  it("rejects malformed tokens without reaching Redis", async () => {
    expect(await exchangeBuildHandoff({ ticket: "a", state: "b", sessionHash: "c" })).toBe(false);
    const empty = await readBuildHandoffSession("bad");
    expect(empty.authenticated).toBe(false);
    expect(empty.onboarding).toBeNull();
    expect(isAppSessionResponse(empty)).toBe(true);
  });
  it("supports immediate single-session and whole-account revocation", async () => {
    const state = sha256(randomOpaque());
    const ticket = await issueBuildHandoff({ userId: "user-1", state });
    const sessionHash = sha256(randomOpaque());
    expect(await exchangeBuildHandoff({ ticket, state, sessionHash })).toBe(true);
    await revokeBuildHandoffSession(sessionHash);
    expect((await readBuildHandoffSession(sessionHash)).authenticated).toBe(false);
    const ticket2 = await issueBuildHandoff({ userId: "user-1", state });
    const sessionHash2 = sha256(randomOpaque());
    expect(await exchangeBuildHandoff({ ticket: ticket2, state, sessionHash: sessionHash2 })).toBe(true);
    await revokeUserBuildSessions("user-1");
    expect((await readBuildHandoffSession(sessionHash2)).authenticated).toBe(false);
  });
  it("browser session expiry does not revoke generation authority; explicit revocation still does",async()=>{
    const state=sha256(randomOpaque()),hash=sha256(randomOpaque());
    const ticket=await issueBuildHandoff({userId:"user-1",state});
    expect(await exchangeBuildHandoff({ticket,state,sessionHash:hash})).toBe(true);
    mocks.keys.delete("zoeskoul:build-handoff:v1:session:"+hash);
    expect((await readBuildHandoffSession(hash)).authenticated).toBe(false);
    expect(await mocks.authority.readGenerationAuthority(null,{userId:"user-1",sessionHash:hash})).toBe("active");
    await revokeBuildHandoffSession(hash);
    expect(await mocks.authority.readGenerationAuthority(null,{userId:"user-1",sessionHash:hash})).toBe("revoked");
  });
  it("a Redis epoch reset cannot resurrect account authority or old handoff tickets",async()=>{
    const state=sha256(randomOpaque()),hash=sha256(randomOpaque());
    expect(await exchangeBuildHandoff({ticket:await issueBuildHandoff({userId:"user-1",state}),state,sessionHash:hash})).toBe(true);
    const pending=await issueBuildHandoff({userId:"user-1",state});
    await revokeUserBuildSessions("user-1");
    mocks.keys.delete("zoeskoul:build-handoff:v1:epoch:user-1");
    expect(await exchangeBuildHandoff({ticket:pending,state,sessionHash:sha256(randomOpaque())})).toBe(false);
    expect(await mocks.authority.readGenerationAuthority(null,{userId:"user-1",sessionHash:hash})).toBe("revoked");
  });
  it("does not silently enroll an existing session without durable provenance",async()=>{
    const hash=sha256(randomOpaque());
    mocks.keys.set("zoeskoul:build-handoff:v1:session:"+hash,JSON.stringify({userId:"user-1",epoch:"0"}));
    expect((await readBuildHandoffSession(hash)).authenticated).toBe(false);
    expect(mocks.authorities.size).toBe(0);
  });
  it("fails closed when account is deleted", async () => {
    const state = sha256(randomOpaque()); const ticket = await issueBuildHandoff({ userId: "user-1", state });
    const sessionHash = sha256(randomOpaque());
    mocks.findUnique.mockResolvedValueOnce({ id: "user-1" }).mockResolvedValueOnce(null);
    expect(await exchangeBuildHandoff({ ticket, state, sessionHash })).toBe(true);
    expect((await readBuildHandoffSession(sessionHash)).authenticated).toBe(false);
  });
  it("renews Redis session and its logout index together, without issuing a new ticket", async () => {
    const state = sha256(randomOpaque());
    const ticket = await issueBuildHandoff({ userId: "user-1", state });
    const sessionHash = sha256(randomOpaque());
    expect(await exchangeBuildHandoff({ ticket, state, sessionHash })).toBe(true);
    const live = await renewBuildHandoffSession(sessionHash);
    expect(live.authenticated).toBe(true);
    expect(mocks.expiries.get("zoeskoul:build-handoff:v1:session:" + sessionHash))
      .toBe(BUILD_SESSION_SECONDS);
    expect(mocks.expiries.get("zoeskoul:build-handoff:v1:user:user-1"))
      .toBe(BUILD_SESSION_SECONDS + 60);
  });
  it("never renews a revoked or absent session", async () => {
    const state = sha256(randomOpaque());
    const ticket = await issueBuildHandoff({ userId: "user-1", state });
    const hash = sha256(randomOpaque());
    expect(await exchangeBuildHandoff({ ticket, state, sessionHash: hash })).toBe(true);
    await revokeUserBuildSessions("user-1");
    expect((await renewBuildHandoffSession(hash)).authenticated).toBe(false);
    expect((await renewBuildHandoffSession("invalid")).authenticated).toBe(false);
    expect(mocks.expiries.has("zoeskoul:build-handoff:v1:session:" + hash)).toBe(false);
  });

});
