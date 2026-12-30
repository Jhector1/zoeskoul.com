import {storeDelegated} from "../commerce/paymentService";
import { SUPPORT_COOKIE } from "@/lib/auth/supportPolicy";
import "server-only";
import { NextRequest } from "next/server";
import { SESSION_COOKIE, sha256, isOpaque } from "@/lib/auth/buildHandoff";
import { sendPayment, unavailable } from "@zoeskoul/platform-server/payment";

export async function merchantRequest(req: NextRequest, command: Record<string, unknown>) {
  if (req.cookies.has(SUPPORT_COOKIE)) return new Response(null, { status: 403 });
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (!isOpaque(token)) return new Response(null, { status: 401 });
  try {
    return await sendPayment(
      "zoebuild",
      "/internal/merchant",
      new Request("https://payment.invalid/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...command, sessionHash: sha256(token) }),
      }),
    );
  } catch {
    return unavailable();
  }
}

export async function configureStore(request:Request,projectId:string,storeId:string,environment:string,operation:string,value?:unknown){
  if(!await storeDelegated(environment))return new Response(null,{status:503});
  return merchantRequest(new NextRequest(request.url,{headers:request.headers}),{action:"store-configure",projectId,storeId,environment,operation,value});
}
