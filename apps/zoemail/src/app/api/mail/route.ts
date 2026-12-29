import type { NextRequest } from "next/server";
import { scope, headers, session } from "../../../session";
import { execute } from "../../../commands";
import { digest, displayError, need } from "../../../provider";

export async function POST(req: NextRequest) {
  try {
    const identity = await session(req);
    need(req.headers.get("content-type") === "application/json");
    const reader = req.body?.getReader();
    need(reader);
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.length;
      if (length > 6000000) {
        await reader.cancel();
        throw Error("TOO_LARGE");
      }
      chunks.push(part.value);
    }
    const input = JSON.parse(Buffer.concat(chunks).toString());
    need(input && typeof input === "object" && !Array.isArray(input));
    const stamp = digest(JSON.stringify([identity.userId, identity.authority, scope()]));
    need(input.action === "list" || input.stamp === stamp, "MAIL_SESSION_EXPIRED");
    const result = await execute({ tenantId: scope(), identity }, input);
    if (result && "content" in result && "filename" in result) {
      return new Response(new Uint8Array(result.content), {
        headers: {
          ...headers,
          "Content-Type": "application/octet-stream",
          "Content-Disposition": 'attachment; filename="' + result.filename + '"',
          "Content-Security-Policy": "sandbox; default-src \'none\'",
        },
      });
    }
    return Response.json({ result, stamp }, { headers });
  } catch (e) {
    const error = displayError(e);
    return Response.json(
      { error },
      {
        headers,
        status:
          error === "MAIL_SESSION_EXPIRED"
            ? 401
            : error === "MAIL_DENIED"
              ? 403
              : error === "RATE_LIMIT"
                ? 429
                : 400,
      },
    );
  }
}
