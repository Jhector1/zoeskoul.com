import type {AccountsSessionProof} from "@zoeskoul/platform-auth";

// An absolute lifetime prevents Auth.js rolling JWT renewal from extending SSO
// indefinitely. The same proof follows the central and exchanged Web sessions.
export const ACCOUNTS_SESSION_SECONDS = 24 * 60 * 60;
export function parseAccountsSessionProof(value:unknown):AccountsSessionProof|null {
  if(!value || typeof value!=="object" || Array.isArray(value)) return null;
  const {epoch,expiresAt,browser}=value as Record<string,unknown>;
  if(typeof epoch!=="string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(epoch) || typeof expiresAt!=="number" || !Number.isSafeInteger(expiresAt) || expiresAt<=0) return null;
  if(browser!==undefined && (typeof browser!=="string" || !/^[a-f0-9]{64}$/.test(browser)))return null;
  return {epoch,expiresAt,...(typeof browser==="string"?{browser}:{})};
}
export function activeAccountsSessionProof(value:unknown,now=Date.now()):AccountsSessionProof|null {
  const proof=parseAccountsSessionProof(value);
  return proof && proof.expiresAt>now && proof.expiresAt<=now+ACCOUNTS_SESSION_SECONDS*1000 ? proof:null;
}
export async function validateAccountsSessionProof(userId:unknown,value:unknown,readEpoch:(userId:string)=>Promise<string|null>,now=Date.now()):Promise<boolean> {
  if(typeof userId!=="string" || !userId.trim() || userId.length>128)return false;
  const proof=activeAccountsSessionProof(value,now);
  return !!proof && await readEpoch(userId)===proof.epoch;
}
