import "server-only";
import type {NextRequest} from "next/server";
import {mailApplication,explicitLogoutPost} from "@zoeskoul/app-config/accounts";
import {signupProductOrigin} from "@zoeskoul/app-config/signup-product";
import {createPlatformAuth,readPlatformToken,type VerifiedAccountsIdentity} from "@zoeskoul/platform-auth";
import {accountsExchangeConfig,accountsExchangeEnvironment} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import {accountsClaims} from "@zoeskoul/platform-server/auth/accountsSessionAuthority";
import {businessContext} from "@zoeskoul/platform-server/mail/policy";
import {getPrismaClient} from "@zoeskoul/db";

export const origin=mailApplication.localOrigin;
export const headers={"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"};
export function scope() {
  const business=process.env.ZOEMAIL_BUSINESS;
  if(!business || process.env.NODE_ENV!=="development" || process.env.ZOEMAIL_LOCAL!=="1") throw Error("MAIL_DISABLED");
  return business;
}
export function configuration(req:NextRequest) {
  const c=accountsExchangeConfig();
  if(!c || accountsExchangeEnvironment(c)!=="development" || signupProductOrigin("zoemail")!==origin ||
     process.env.AUTH_URL!==origin || (process.env.AUTH_SECRET?.length??0)<32 ||
     req.headers.get("host")!==new URL(origin).host || req.headers.has("authorization") ||
     (req.method!=="GET" && !explicitLogoutPost(req,origin))) throw Error("MAIL_DISABLED");
  scope();
  return c;
}
async function verify(userId:unknown,proof:unknown) {
  if(typeof userId!=="string") return false;
  try {
    await getPrismaClient().$transaction(tx=>businessContext(tx,scope(),{userId,authority:proof as VerifiedAccountsIdentity["authority"]}));
    return true;
  } catch {return false;}
}
export function auth(verified?:VerifiedAccountsIdentity) {
  return createPlatformAuth({prisma:getPrismaClient() as Parameters<typeof createPlatformAuth>[0]["prisma"],
    accountsSessionAuthority:{audience:"zoemail",verify},verifiedAccountsIdentity:()=>verified??null,
    resolveRedirect:async()=>origin+"/"});
}
export async function session(req:NextRequest) {
  configuration(req);
  const token=await readPlatformToken({req,secret:process.env.AUTH_SECRET!,secureCookie:false});
  const claims=accountsClaims(token,"zoemail");
  if(!claims || !await verify(claims.userId,claims.authority)) throw Error("MAIL_SESSION_EXPIRED");
  return claims;
}
