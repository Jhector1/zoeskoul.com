import {mailProductionRuntimeConfigured} from "@zoeskoul/app-config/accounts";
import type { NextRequest } from "next/server";
import { getAccountsExchangeStore } from "@zoeskoul/platform-server/auth/accountsExchangeStore";
import { configuration, scope, headers, directoryShell, attestDirectory } from "../../../session";
import { attestMailRuntime, attestReceipts } from "../../../runtime";
import { db } from "../../../store";
export const dynamic = "force-dynamic";
// Web readiness only. Workers and external transports have separate acceptance probes.
export async function GET(req: NextRequest) {
  let ok = false;
  try {
    if(!mailProductionRuntimeConfigured() || process.env.ZOEMAIL_RETENTION_ONLY!=="1")
      await getAccountsExchangeStore(configuration(req));
    if(directoryShell()){
      await attestDirectory();
      return Response.json({ok:true,service:"zoemail-directory"},{headers});
    }
    await attestMailRuntime(scope());
    if(mailProductionRuntimeConfigured()){
      if(process.env.ZOEMAIL_RECEIPTS_ENABLED==="1" || process.env.ZOEMAIL_RETENTION_ONLY==="1")await attestReceipts();
      if(process.env.ZOEMAIL_R2_ARCHIVE==="1") (await import("../../../payloadStorage")).storage(scope(),"media");
    }
    ok = !!(await db().mailTenant.findFirst({
      where: { id: scope(), enabled: true },
      select: { id: true },
    }));
  } catch {
    /* disclose no connection details */
  }
  return Response.json({ ok, service: "zoemail" }, { headers, status: ok ? 200 : 503 });
}
