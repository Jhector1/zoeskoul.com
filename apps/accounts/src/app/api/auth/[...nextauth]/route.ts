import type {NextRequest} from "next/server";
import {withSignupCallback} from "@zoeskoul/platform-server/auth/signupContext";
import {centralAuth} from "../../../../lib/centralAuth";
import {configuredAccountsRequest} from "../../../../lib/accountsRequest";
export const runtime="nodejs";
export const dynamic="force-dynamic";
async function handle(request:NextRequest,method:"GET"|"POST") {
  const config=configuredAccountsRequest(request);
  // Only provider callbacks are public in this local rehearsal. Sign-in is
  // initiated by the validated flow route using the existing Auth.js action.
  if(!config||!/^\/api\/auth\/callback\/(google|keycloak)$/.test(request.nextUrl.pathname))return new Response(null,{status:404,headers:{"Cache-Control":"no-store"}});
  return withSignupCallback(request,async()=> (await centralAuth(config)).handlers[method](request));
}
export const GET=(request:NextRequest)=>handle(request,"GET");
export const POST=(request:NextRequest)=>handle(request,"POST");
