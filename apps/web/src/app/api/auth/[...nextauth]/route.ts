import { handlers } from "@/lib/auth";
import { withSignupCallback } from "@/lib/auth/signupContext";
import {accountsProductionRequested} from "@zoeskoul/app-config/accounts";
import type { NextRequest } from "next/server";

export const runtime = "nodejs";
function handle(request:NextRequest,method:"GET"|"POST") {
  // Server-side signIn/signOut actions call Auth.js directly. Public OAuth
  // initiation/callback and local-only signout must not bypass the central
  // exchange or the durable account-wide logout route.
  if(accountsProductionRequested() && !/^\/api\/auth\/(session|csrf|providers)$/.test(request.nextUrl.pathname))return new Response(null,{status:404,headers:{"Cache-Control":"no-store"}});
  return withSignupCallback(request,()=>handlers[method](request));
}
export const GET = (request: NextRequest) => handle(request,"GET");
export const POST = (request: NextRequest) => handle(request,"POST");
