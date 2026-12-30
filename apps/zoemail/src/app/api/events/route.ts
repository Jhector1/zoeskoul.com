import {local} from "../../../store";
import { scope } from "../../../session";
import { webhook } from "../../../engines";
import { readBoundedRequestBody } from "@zoeskoul/platform-server/server/readBoundedRequestBody";
export async function POST(req: Request) {
  try {
    local();
    const bytes = await readBoundedRequestBody(req, 64000);
    if (!bytes || req.headers.has("origin")) throw Error();
    return Response.json(
      await webhook(
        scope(),
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
        req.headers.get("x-mail-time") ?? "",
        req.headers.get("x-mail-signature") ?? "",
        req.headers.get("x-postal-signature-256") ?? "",
      ),
    );
  } catch (e) {
    if (e instanceof Error && e.message === "BUSY")
      return new Response(null, { status: 503, headers: { "Retry-After": "5" } });
    return new Response(null, { status: 403 });
  }
}
