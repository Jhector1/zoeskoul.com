import {accountsExchangeConfig,accountsExchangeRequested,accountsAuthHostConfigured} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
export const dynamic = "force-dynamic";
export function GET() {
  const requested=accountsExchangeRequested();
  const config=accountsExchangeConfig();
  const configured=!!config && accountsAuthHostConfigured(config,"accounts");
  const ok=!requested || configured;
  return Response.json({ok,service:"accounts",mode:requested?(configured?"central-authority-configured":"central-authority-invalid"):"web-authority-compatibility",oauthAuthority:configured}, {status:ok?200:503,headers:{"Cache-Control":"no-store"}});
}
