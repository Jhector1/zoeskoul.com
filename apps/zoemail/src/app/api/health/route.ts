import type { NextRequest } from "next/server";
import { getAccountsExchangeStore } from "@zoeskoul/platform-server/auth/accountsExchangeStore";
import { configuration, scope, headers } from "../../../session";
import { attestMailRuntime } from "../../../runtime";
import { db } from "../../../store";
export const dynamic = "force-dynamic";
// Web readiness only. Workers and external transports have separate acceptance probes.
export async function GET(req: NextRequest) {
  let ok = false;
  try {
    await getAccountsExchangeStore(configuration(req));
    await attestMailRuntime(scope());
    ok = !!(await db().mailTenant.findFirst({
      where: { id: scope(), enabled: true },
      select: { id: true },
    }));
  } catch {
    /* disclose no connection details */
  }
  return Response.json({ ok, service: "zoemail" }, { headers, status: ok ? 200 : 503 });
}
