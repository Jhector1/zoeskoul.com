import "server-only";
import {verifiedAccountsIdentity} from "@zoeskoul/platform-auth/accounts-exchange";
import type {NextRequest} from "next/server";
import {mailApplication,explicitLogoutPost,mailStagingRuntimeConfigured,mailProductionRuntimeConfigured} from "@zoeskoul/app-config/accounts";
import {attestMailRuntime,publicSelector} from "./runtime";
import {createPlatformAuth,readPlatformToken,type AccountsSessionProof} from "@zoeskoul/platform-auth";
import {accountsExchangeConfig,accountsExchangeEnvironment,accountsMailExchangeOrigin,accountsCanonicalRequestUrl,accountsTokenSecureCookie} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import {accountsClaims} from "@zoeskoul/platform-server/auth/accountsSessionAuthority";
import {browserActive} from "@zoeskoul/platform-server/auth/browserAuthority";
import {businessContext} from "@zoeskoul/platform-server/mail/policy";
import {getPrismaClient} from "@zoeskoul/db";

import {directoryEnabled} from "@zoeskoul/platform-server/mail/directory";
import {platformPostgres} from "@zoeskoul/app-config/postgres-policy";
export function directoryShell(){
  if(process.env.ZOEMAIL_DIRECTORY_SHELL!=="1")return false;
  const db=new URL(process.env.DATABASE_URL??"");
  const redis=new URL(process.env.ZOESKOUL_BUILD_HANDOFF_REDIS_URL??"");
  if(!directoryEnabled() || db.protocol!=="postgresql:" || db.host!==platformPostgres.hostPort ||
     db.username!=="zoemail_directory" || db.pathname!=="/zoeskoul" || !db.password || db.search || db.hash ||
     redis.protocol!=="redis:" || redis.host!=="zoebuild-handoff-redis:6379" || redis.pathname!=="/0" ||
     !redis.password || redis.search || redis.hash || !/^[a-f0-9]{64}$/.test(process.env.AUTH_SECRET??"") ||
     !/^[1-9][0-9]{15,19}$/.test(process.env.ZOEMAIL_DB_SYSTEM_ID??""))throw Error("MAIL_DISABLED");
  return true;
}
export async function attestDirectory() {
  if(!directoryShell())throw Error("MAIL_DISABLED");
  const [result]=await getPrismaClient().$queryRaw<{ok:boolean}[]>
    `SELECT current_database()='zoeskoul' AND session_user=current_user AND current_user='zoemail_directory'
      AND system_identifier::text=${process.env.ZOEMAIL_DB_SYSTEM_ID!} AND NOT pg_is_in_recovery()
      AND NOT has_any_column_privilege('"MailBox"','SELECT,INSERT,UPDATE')
      AND NOT has_any_column_privilege('"PlatformResourceGrant"','SELECT,INSERT,UPDATE')
      AND EXISTS(SELECT FROM pg_roles WHERE rolname=current_user AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication))
      AS ok FROM pg_control_system()`;
  if(!result?.ok)throw Error("MAIL_DISABLED");
}
export function origin() {
  return (directoryShell() || mailProductionRuntimeConfigured())?mailApplication.productionOrigin:mailStagingRuntimeConfigured()?mailApplication.stagingOrigin:mailApplication.localOrigin;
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
     (accountsExchangeEnvironment(c)!=="development" && (!(directoryShell() || mailStagingRuntimeConfigured() || mailProductionRuntimeConfigured()) ||
       !accountsCanonicalRequestUrl(req,c,"zoemail"))) ||
     (req.method!=="GET" && !explicitLogoutPost(req,expected))) throw Error("MAIL_DISABLED");
  if(!directoryShell())scope();
  return c;
}
export async function authorizeWorkspace(userId:string,authority:AccountsSessionProof) {
  return getPrismaClient().$transaction(tx=>businessContext(tx,scope(),{userId,authority}));
}
// The embedded gateway requires both authentication and workspace access.
export async function verify(userId:string,proof:AccountsSessionProof) {
  try {
    if(!await verifySession(userId,proof))return false;
    await authorizeWorkspace(userId,proof);
    return true;
  } catch {return false;}
}
// The single-use Accounts grant and live browser lease authenticate this
// browser. Only the restricted tenant projection can authorize workspace data.
export async function verifySession(userId:unknown,proof:unknown) {
  if(typeof userId!=="string")return false;
  if(directoryShell()){
    await attestDirectory();
    if(!await browserActive(userId,proof))return false;
    const [row]=await getPrismaClient().$queryRaw<{ok:boolean}[]>
      `SELECT public.mail_directory_active(${userId},${(proof as AccountsSessionProof).epoch}::uuid) AS ok`;
    return row?.ok===true;
  }
  await attestMailRuntime(scope());
  return browserActive(userId,proof);
}
export function auth() {
  return createPlatformAuth({prisma:getPrismaClient() as Parameters<typeof createPlatformAuth>[0]["prisma"],
    accountsSessionAuthority:{audience:"zoemail",verify:verifySession},verifiedAccountsIdentity,
    resolveRedirect:async()=>origin()+"/"});
}
export async function session(req:NextRequest) {
  const c=configuration(req);
  const token=await readPlatformToken({req,secret:process.env.AUTH_SECRET!,secureCookie:accountsTokenSecureCookie(c)});
  const claims=accountsClaims(token,"zoemail");
  if(!claims || (accountsExchangeEnvironment(c)==="staging" && claims.provider!=="keycloak") || !await verifySession(claims.userId,claims.authority)) throw Error("MAIL_SESSION_EXPIRED");
  return claims;
}
