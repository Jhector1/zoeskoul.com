import {browserActive,newBrowserLogin} from "./browserAuthority";
import "server-only";
import {ensureGenerationAuthorityEpoch} from "@zoeskoul/db/zoe-generation-authority";
import type {AccountsSessionProof} from "@zoeskoul/platform-auth";
import {prisma} from "../prisma";
import {ACCOUNTS_SESSION_SECONDS,activeAccountsSessionProof,validateAccountsSessionProof} from "./accountsSessionProof";
import {assertAccountsStagingDatabase} from "./accountsStagingDatabase";
import {isAccountsProvider,type AccountsIdentity} from "./accountsExchangeProtocol";

// Reuse the existing durable account revocation fence. This epoch is not a
// credential; only a verified Auth.js JWT or a consumed exchange may carry it.
async function readEpoch(userId:string):Promise<string|null> {
  await assertAccountsStagingDatabase();
  const row=await prisma.zoeBuildGenerationAccountAuthority.findUnique({where:{userId},select:{epoch:true}});
  return row?.epoch??null;
}
export async function issueAccountsSessionAuthority(userId:string):Promise<AccountsSessionProof|null> {
  await assertAccountsStagingDatabase();
  const epoch=await ensureGenerationAuthorityEpoch(prisma,userId);
  return epoch ? newBrowserLogin(userId,epoch,Date.now()+ACCOUNTS_SESSION_SECONDS*1000):null;
}
export async function verifyAccountsSessionAuthority(userId:unknown,proof:unknown):Promise<boolean> {
  return typeof userId==="string" && await validateAccountsSessionProof(userId,proof,readEpoch) && await browserActive(userId,proof);
}
export function accountsClaims(token:unknown,audience:"accounts"|"website"|"zoemail"):AccountsIdentity|null {
  if(!token || typeof token!=="object")return null;
  const t=token as Record<string,unknown>;
  const authority=activeAccountsSessionProof(t.accounts_authority);
  if(t.accounts_audience!==audience || !authority || typeof t.uid!=="string" || !isAccountsProvider(t.provider) || !t.uid.trim() || t.uid.length>128)return null;
  return {userId:t.uid,provider:t.provider,authority,...(t.provider==="keycloak" && typeof t.kc_id_token==="string" && t.kc_id_token.length<=16384?{keycloakIdToken:t.kc_id_token}:{})};
}

export async function readActiveAccountsIdentity(token:unknown,audience:"accounts"|"website"):Promise<AccountsIdentity|null> {
  const identity = accountsClaims(token, audience);
  return identity && await verifyAccountsSessionAuthority(identity.userId, identity.authority) ? identity : null;
}

// Logout only. A verified Accounts JWT is no longer active after the product
// POST. These claims can only match an already-issued one-use continuation.
export function logoutCookieClaims(token: unknown) {
  return accountsClaims(token, "accounts");
}
