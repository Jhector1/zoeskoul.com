import { NextRequest } from "next/server";
import { bounded } from "@zoeskoul/platform-server/payment";
import { merchantRequest } from "@/lib/billing/merchantPayment";
export const dynamic = "force-dynamic";
export async function POST(req: NextRequest) {
  if (
    !process.env.NEXT_PUBLIC_ZOEBUILD_ORIGIN ||
    req.headers.get("origin") !== process.env.NEXT_PUBLIC_ZOEBUILD_ORIGIN ||
    req.headers.get("content-type")?.split(";")[0] !== "application/json"
  )
    return new Response(null, { status: 403 });
  try {
    const input = JSON.parse((await bounded(req, 4096)).toString());
    if (
      !["store-key","options","list", "begin", "moncash", "health", "onboard", "bind", "unbind", "disconnect", "refund", "approve-refund"].includes(
        input.action,
      )
    )
      return new Response(null, { status: 400 });
    return merchantRequest(req, input);
  } catch {
    return new Response(null, { status: 400 });
  }
}
