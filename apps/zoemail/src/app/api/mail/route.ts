import {mailStagingRuntimeConfigured} from "@zoeskoul/app-config/accounts";
import { readBoundedRequestBody } from "@zoeskoul/platform-server/server/readBoundedRequestBody";
import type { NextRequest } from "next/server";
import { scope, headers, session } from "../../../session";
import { execute } from "../../../commands";
import { digest, displayError, need } from "../../../provider";

export async function POST(req: NextRequest) {
  try {
    const identity = await session(req);
    need(req.headers.get("content-type") === "application/json");
    const bytes = await readBoundedRequestBody(req, 6000000);
    need(bytes, "TOO_LARGE");
    const input = JSON.parse(Buffer.from(bytes).toString());
    need(input && typeof input === "object" && !Array.isArray(input));
    // V1J2 admits the authenticated inbox shell only. Later integration gates
    // must explicitly admit provider operations, AI, writes and worker lanes.
    need(!mailStagingRuntimeConfigured() || input.action==="list", "MAIL_DISABLED");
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
              : error === "RATE_LIMIT" || error === "BUSY"
                ? 429
                : 400,
      },
    );
  }
}
