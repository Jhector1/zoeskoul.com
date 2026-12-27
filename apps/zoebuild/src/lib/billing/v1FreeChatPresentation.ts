import "server-only";
import {reconcileLegacyBuilderAccount} from "./legacyBuilderAccountReconciliation";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {fundBuilderFreeMonth,readBuilderFreeMonth,reconcileEndedBuilderFunding} from "@zoeskoul/platform-server/ai-credits/ledger";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {loadBuildAccessSnapshot} from "@/lib/build/buildAccessSnapshot";
import type {BuildAccessSnapshot} from "@zoeskoul/build-application";
export type FreeChatPresentation=Awaited<ReturnType<typeof readBuilderFreeMonth>>;
/** Authenticated page-entry activation for eligible Free accounts.
 * The canonical ledger owns eligibility, owner/wallet locking, the UTC month
 * and storage. A missing paid grant alone is never Free eligibility.
 * Authenticated page rendering (including prefetch) may allocate once,
 * but never dispatches a provider request. Do not use on public pages. */
export async function loadOrActivateV1FreeAccount(userId:string):Promise<FreeChatPresentation|null>{
 const access=await loadCurrentBuildAccessSnapshot(undefined,{requireAuthority:true});
 return activateFromAccess(userId,access);
}
/** Trusted server-only login adapter. Call exclusively after the Web authority
 * has authenticated the newly exchanged builder session, never with a request
 * body or arbitrary client-supplied owner. Page entry remains the retry path. */
export async function activateV1FreeAccountForVerifiedLogin(userId:string):Promise<FreeChatPresentation|null>{
 if(!userId.trim())return null;
 return activateFromAccess(userId,await loadBuildAccessSnapshot(userId));
}
async function activateFromAccess(userId:string,access:BuildAccessSnapshot):Promise<FreeChatPresentation|null>{
 if(access.userId!==userId||access.entitlements.length!==0)return null;
 try{
  const input={client:prisma,userId,now:new Date()};
  await reconcileLegacyBuilderAccount(userId).catch(()=>{});
  const current=await readBuilderFreeMonth(input).catch(async error=>{
    const code=error instanceof Error&&"code" in error?error.code:null;
    if(code!=="V1_FREE_FUNDING_CONFLICT"&&code!=="V1_FREE_STORAGE_CONFLICT")throw error;
    await reconcileEndedBuilderFunding(input);
    return readBuilderFreeMonth(input);
  });
  if(current.kind==="active")return current;
  // Both concurrent page entries and a first chat can request this grant.
  // The canonical funding transaction locks the owner and is idempotent.
  await fundBuilderFreeMonth(input);
  const active=await readBuilderFreeMonth(input);
  if(active.kind!=="active")throw Error("V1_FREE_ACTIVATION_UNCONFIRMED");
  return active;
 }
 catch(error){const code=error instanceof Error&&"code" in error?error.code:null;if(code==="V1_FREE_ELIGIBILITY_REQUIRED"||code==="V1_FREE_FUNDING_CONFLICT"||code==="V1_FREE_STORAGE_CONFLICT")return null;throw error;}
}
