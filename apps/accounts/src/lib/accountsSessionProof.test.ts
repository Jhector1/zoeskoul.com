import {describe,it,expect,vi} from "vitest";
import {ACCOUNTS_SESSION_SECONDS,activeAccountsSessionProof,validateAccountsSessionProof} from "@zoeskoul/platform-server/auth/accountsSessionProof";
const epoch="12345678-1234-4234-8234-123456789012",other="12345678-1234-4234-8234-123456789013";
const now=1700000000000,proof={epoch,expiresAt:now+60000};
describe("persistent Accounts session proof",()=>{
  it("accepts only the matching durable user epoch",async()=>{
    const read=vi.fn(async(id:string)=>id==="owner"?epoch:other);
    expect(await validateAccountsSessionProof("owner",proof,read,now)).toBe(true);
    expect(await validateAccountsSessionProof("other",proof,read,now)).toBe(false);
  });
  it("rejects the same proof after account-wide logout",async()=>{
    let current=epoch;const read=async()=>current;
    expect(await validateAccountsSessionProof("owner",proof,read,now)).toBe(true);
    current=other;
    expect(await validateAccountsSessionProof("owner",proof,read,now)).toBe(false);
  });
  it("never authorizes a missing epoch or unavailable database",async()=>{
    expect(await validateAccountsSessionProof("owner",proof,async()=>null,now)).toBe(false);
    await expect(validateAccountsSessionProof("owner",proof,async()=>{throw Error("DB_DOWN")},now)).rejects.toThrow("DB_DOWN");
  });
  it("rejects expired and implausibly long proofs",()=>{
    expect(activeAccountsSessionProof(proof,proof.expiresAt)).toBeNull();
    expect(activeAccountsSessionProof({...proof,expiresAt:now+ACCOUNTS_SESSION_SECONDS*1000+1},now)).toBeNull();
  });
  it("rejects missing and malformed authority without reading the database",async()=>{
    const read=vi.fn(async()=>epoch);
    for(const p of [null,undefined,{}, {epoch:"0",expiresAt:now+1},{epoch,expiresAt:Infinity},{epoch,expiresAt:"tomorrow"}])expect(await validateAccountsSessionProof("owner",p,read,now)).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });
  it("does not extend the deadline during session verification",async()=>{
    expect(await validateAccountsSessionProof("owner",proof,async()=>epoch,now+59000)).toBe(true);
    expect(await validateAccountsSessionProof("owner",proof,async()=>epoch,now+60000)).toBe(false);
    expect(proof.expiresAt).toBe(now+60000);
  });
});
