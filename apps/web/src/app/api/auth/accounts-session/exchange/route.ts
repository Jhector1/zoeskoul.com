import {NextResponse,type NextRequest} from "next/server";
import {signIn} from "@/lib/auth";
import {prisma} from "@/lib/prisma";
import {ACCOUNTS_EXCHANGE_PROVIDER} from "@zoeskoul/platform-auth";
import {withVerifiedAccountsIdentity} from "@/lib/auth/accountsVerifiedIdentity";
import {accountsExchangeConfig,accountsAuthHostConfigured,accountsWebsiteRequestAllowed,accountsExchangeCookieOptions,type AccountsExchangeConfig,accountsRetryUrl,isExchangeOpaque,WEB_EXCHANGE_COOKIE} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const headers={"Cache-Control":"no-store","Referrer-Policy":"no-referrer"};
function clear(response:NextResponse,config:AccountsExchangeConfig){response.cookies.set(WEB_EXCHANGE_COOKIE,"",{...accountsExchangeCookieOptions(config),maxAge:0});return response;}
export async function GET(request:NextRequest) {
  const config=accountsExchangeConfig();
  if(!config||!accountsAuthHostConfigured(config,"website")||!accountsWebsiteRequestAllowed(request,config))return new Response(null,{status:404,headers});
  if(request.headers.has("authorization"))return new Response(null,{status:403,headers});
  const reject=()=>clear(NextResponse.redirect(accountsRetryUrl(config),{status:303,headers}),config);
  const query=request.nextUrl.searchParams;
  const flow=query.get("flow"),ticket=query.get("ticket"),state=request.cookies.get(WEB_EXCHANGE_COOKIE)?.value;
  if([...query.keys()].length!==2||!isExchangeOpaque(flow)||!isExchangeOpaque(ticket)||!isExchangeOpaque(state))return reject();
  try {
    const {getAccountsExchangeStore}=await import("@zoeskoul/platform-server/auth/accountsExchangeStore");
    const grant=await (await getAccountsExchangeStore(config)).redeem(flow,ticket,state);
    if(!grant)return reject();
    const {verifyAccountsSessionAuthority}=await import("@zoeskoul/platform-server/auth/accountsSessionAuthority");
    if(!await verifyAccountsSessionAuthority(grant.userId,grant.authority))return reject();
    const user=await prisma.user.findUnique({where:{id:grant.userId},select:{id:true,name:true,email:true,image:true}});
    if(!user)return reject();
    // Auth.js issues its normal host-only Web session; never copy an Accounts JWT.
    const result:unknown=await withVerifiedAccountsIdentity({...user,provider:grant.provider,keycloakIdToken:grant.keycloakIdToken,authority:grant.authority},()=>signIn(ACCOUNTS_EXCHANGE_PROVIDER,{redirect:false,redirectTo:grant.callbackUrl}));
    if(typeof result!=="string"||new URL(result,config.website).toString()!==grant.callbackUrl)return reject();
    return clear(NextResponse.redirect(grant.callbackUrl,{status:303,headers}),config);
  } catch {return reject();}
}
