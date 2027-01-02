import {randomBytes} from "node:crypto";
import {getProductionAppOrigin} from "@zoeskoul/app-config";
import {mailApplication} from "@zoeskoul/app-config/accounts";
import {configuration,directoryShell,headers} from "../../../../session";
import {stageCode} from "../../../../oauth";
import type {NextRequest} from "next/server";
export async function GET(request:NextRequest){
  try{
    configuration(request);
    if(!directoryShell())throw Error();
    const query=request.nextUrl.searchParams;
    if(query.has("error")||query.getAll("state").length!==1||query.getAll("code").length!==1)throw Error();
    const state=query.get("state")!;
    const ticket=await stageCode(state,query.get("code")!);
    const nonce=randomBytes(24).toString("hex");
    const origins=[mailApplication.productionOrigin,getProductionAppOrigin("zoebuild")];
    // Neither authorization codes nor provider tokens are sent to the opener.
    return new Response(`<!doctype html><title>ZoeMail</title>Return to ZoeMail to finish connecting.
      <script nonce="${nonce}">history.replaceState(null,"","/");for(const origin of ${JSON.stringify(origins)})
      window.opener?.postMessage(${JSON.stringify({state,ticket})},origin);window.close()</script>`,
      {headers:{...headers,"Content-Type":"text/html; charset=utf-8","Content-Security-Policy":"default-src 'none'; frame-ancestors 'none'; script-src 'nonce-"+nonce+"'"}});
  }catch{return new Response("Authorization expired or cancelled. Return to ZoeMail to try again.",{status:400,headers});}
}
