import {beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({eval:vi.fn(),del:vi.fn(),update:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("./handoffRedis",()=>({getBuildHandoffRedisReady:async()=>m}));
vi.mock("../prisma",()=>({prisma:{zoeBuildGenerationSessionAuthority:{updateMany:m.update}}}));
import {endBrowserLogin} from "./browserAuthority";
const epoch="11111111-1111-4111-8111-111111111111",browser="a".repeat(64),hashes=["b".repeat(64),"c".repeat(64)];
const proof=()=>({epoch,browser,expiresAt:Date.now()+60000});
beforeEach(()=>{m.eval.mockReset().mockResolvedValue(hashes);m.del.mockReset().mockResolvedValue(1);m.update.mockReset().mockResolvedValue({count:2});});
describe("canonical browser revocation",()=>{
  it("uses exactly the current lease and restricted persistence capability",async()=>{
    const p=proof(),revoke=vi.fn(async()=>{expect(m.del).not.toHaveBeenCalled();});
    expect(await endBrowserLogin("owner",p,revoke)).toBe(true);
    expect(m.eval).toHaveBeenCalledWith(expect.stringContaining("SMEMBERS"),2,"zoeskoul:accounts-browser:v1:"+browser,"zoeskoul:accounts-browser:v1:"+browser+":sessions",JSON.stringify(["owner",epoch,p.expiresAt]));
    expect(revoke).toHaveBeenCalledWith("owner",epoch,hashes);
    expect(m.update).not.toHaveBeenCalled();
    expect(m.del).toHaveBeenCalledTimes(1);
  });
  it("keeps the default product persistence scoped to those hashes",async()=>{
    expect(await endBrowserLogin("owner",proof())).toBe(true);
    expect(m.update).toHaveBeenCalledWith({where:{userId:"owner",epoch,sessionHash:{in:hashes},revokedAt:null},data:{revokedAt:expect.any(Date)}});
  });
  it("never reports success or discards the index after a durable failure",async()=>{
    const revoke=vi.fn(async()=>{throw Error("DB unavailable");});
    await expect(endBrowserLogin("owner",proof(),revoke)).rejects.toThrow("DB unavailable");
    expect(m.del).not.toHaveBeenCalled();
  });
  it("denies invalid proofs, wrong leases and invalid hash evidence",async()=>{
    const revoke=vi.fn(async()=>{});
    expect(await endBrowserLogin("owner",{...proof(),browser:"bad"},revoke)).toBe(false);
    expect(m.eval).not.toHaveBeenCalled();
    for(const result of [null,["bad"]]){
      m.eval.mockResolvedValueOnce(result);
      expect(await endBrowserLogin("owner",proof(),revoke)).toBe(false);
    }
    expect(revoke).not.toHaveBeenCalled();
  });
  it("allows logout with no linked Builder sessions",async()=>{
    m.eval.mockResolvedValueOnce([]);
    const revoke=vi.fn(async()=>{});
    expect(await endBrowserLogin("owner",proof(),revoke)).toBe(true);
    expect(revoke).not.toHaveBeenCalled();
  });
});
