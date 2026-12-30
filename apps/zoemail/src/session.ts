import "server-only";
import type {NextRequest} from "next/server";
import {mailApplication,explicitLogoutPost,mailStagingRuntimeConfigured,mailProductionRuntimeConfigured} from "@zoeskoul/app-config/accounts";
import {attestMailRuntime,publicSelector} from "./runtime";
import {createPlatformAuth,readPlatformToken,type VerifiedAccountsIdentity} from "@zoeskoul/platform-auth";
import {accountsExchangeConfig,accountsExchangeEnvironment,accountsMailExchangeOrigin,accountsCanonicalRequestUrl,accountsTokenSecureCookie} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import {accountsClaims} from "@zoeskoul/platform-server/auth/accountsSessionAuthority";
import {browserActive} from "@zoeskoul/platform-server/auth/browserAuthority";
import {businessContext} from "@zoeskoul/platform-server/mail/policy";
import {getPrismaClient} from "@zoeskoul/db";

export function origin() {
  return mailProductionRuntimeConfigured()?mailApplication.productionOrigin:mailStagingRuntimeConfigured()?mailApplication.stagingOrigin:mailApplication.localOrigin;
}
export const headers={"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"};
export function scope() {
  const business=process.env.ZOEMAIL_BUSINESS;
  if(!business || !(mailProductionRuntimeConfigured() || mailStagingRuntimeConfigured() ||
    (process.env.NODE_ENV==="development" && process.env.ZOEMAIL_LOCAL==="1"))) throw Error("MAIL_DISABLED");
  return business;
}
export function configuration(req:NextRequest) {
  const c=accountsExchangeConfig();
  const expected=origin();
  if(mailProductionRuntimeConfigured() && (process.env.ZOEMAIL_RETENTION_ONLY==="1" ||
      req.headers.get("x-zoemail-route")!==publicSelector()))throw Error("MAIL_DISABLED");
  if(!c || accountsMailExchangeOrigin(c)!==expected ||
     process.env.AUTH_URL!==expected || (process.env.AUTH_SECRET?.length??0)<32 ||
     req.headers.get("host")!==new URL(expected).host || req.headers.has("authorization") ||
     (accountsExchangeEnvironment(c)!=="development" && (!(mailStagingRuntimeConfigured() || mailProductionRuntimeConfigured()) ||
       !accountsCanonicalRequestUrl(req,c,"zoemail"))) ||
     (req.method!=="GET" && !explicitLogoutPost(req,expected))) throw Error("MAIL_DISABLED");
  scope();
  return c;
}
export async function verify(userId:unknown,proof:unknown) {
  if(typeof userId!=="string") return false;
  try {
    await attestMailRuntime(scope());
    await getPrismaClient().$transaction(tx=>businessContext(tx,scope(),{userId,authority:proof as VerifiedAccountsIdentity["authority"]}));
    return await browserActive(userId,proof);
  } catch {return false;}
}
export function auth(verified?:VerifiedAccountsIdentity) {
  return createPlatformAuth({prisma:getPrismaClient() as Parameters<typeof createPlatformAuth>[0]["prisma"],
    accountsSessionAuthority:{audience:"zoemail",verify},verifiedAccountsIdentity:()=>verified??null,
    resolveRedirect:async()=>origin()+"/"});
}
export async function session(req:NextRequest) {
  const c=configuration(req);
  const token=await readPlatformToken({req,secret:process.env.AUTH_SECRET!,secureCookie:accountsTokenSecureCookie(c)});
  const claims=accountsClaims(token,"zoemail");
  if(!claims || (accountsExchangeEnvironment(c)!=="development" && claims.provider!=="keycloak") || !await verify(claims.userId,claims.authority)) throw Error("MAIL_SESSION_EXPIRED");
  return claims;
}
