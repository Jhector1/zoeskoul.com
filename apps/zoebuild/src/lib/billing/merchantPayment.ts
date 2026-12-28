import "server-only";
import { NextRequest } from "next/server";
import { SESSION_COOKIE, sha256, isOpaque } from "@/lib/auth/buildHandoff";
import { sendPayment, unavailable } from "@zoeskoul/platform-server/payment";

export async function merchantRequest(req: NextRequest, command: Record<string, unknown>) {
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
