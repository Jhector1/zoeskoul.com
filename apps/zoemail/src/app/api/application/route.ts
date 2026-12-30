import {local} from "../../../store";
import { timingSafeEqual } from "node:crypto";
import { readBoundedRequestBody } from "@zoeskoul/platform-server/server/readBoundedRequestBody";
import { submit } from "../../../applications";
import { scope, headers } from "../../../session";
import { need } from "../../../provider";
export async function POST(req: Request) {
  try {
    local();
    const secret = Buffer.from(process.env.ZOEMAIL_GATEWAY_SECRET ?? ""),
      proof = Buffer.from(req.headers.get("x-zoemail-authority") ?? "");
    need(
      !req.headers.has("origin") &&
        !req.headers.has("cookie") &&
        req.headers.get("host") === "127.0.0.1:3006" &&
        secret.length >= 40 &&
        secret.length === proof.length &&
        timingSafeEqual(secret, proof),
    );
    const bytes = await readBoundedRequestBody(req, 780000);
    need(bytes);
    const { projectId, owner, input, privateApp } = JSON.parse(Buffer.from(bytes).toString());
    return Response.json(await submit(scope(), projectId, owner, input, privateApp === true), { headers });
  } catch {
    return new Response(null, { status: 403, headers });
  }
}
