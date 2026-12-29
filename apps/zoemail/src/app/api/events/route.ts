import { scope } from "../../../session";
import { webhook } from "../../../engines";
import { readBoundedRequestBody } from "@zoeskoul/platform-server/server/readBoundedRequestBody";
export async function POST(req: Request) {
  try {
    const bytes = await readBoundedRequestBody(req, 64000);
    if (!bytes || req.headers.has("origin")) throw Error();
    return Response.json(
      await webhook(
        scope(),
        Buffer.from(bytes).toString(),
        req.headers.get("x-mail-time") ?? "",
        req.headers.get("x-mail-signature") ?? "",
      ),
    );
  } catch {
    return new Response(null, { status: 403 });
  }
}
