import { Client } from "pg";
import { isIP } from "node:net";
import { checkServerIdentity } from "node:tls";
import { AppDatabaseProvisionFault, type AdminConnect } from "./standalonePostgres.js";

/** Operator-owned configuration only. Never derive this from generated source,
 * a browser request or the platform's DATABASE_URL. The provisioner still
 * verifies the exact application cluster system identifier before DDL. */
export type StandalonePostgresAdminEndpoint = Readonly<{
  host: string; port: number; caPem: string; username: string; password: string;
}>;
function assertEndpoint(input: StandalonePostgresAdminEndpoint): void {
  const host = input.host;
  const dns = typeof host === "string" && host.length <= 253 && host.split(".").every(label => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label));
  if (typeof host !== "string" || (!isIP(host) && !dns) || !Number.isInteger(input.port) || input.port < 1 || input.port > 65535 ||
    typeof input.caPem !== "string" || input.caPem.length > 128 * 1024 || !input.caPem.includes("-----BEGIN CERTIFICATE-----") ||
    !/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(input.username) || typeof input.password !== "string" || input.password.length < 16 || input.password.length > 1024 || input.password.includes("\0")) {
    throw new AppDatabaseProvisionFault("APP_DATABASE_ADMIN_ENDPOINT_INVALID");
  }
}

/** Fresh non-pooled pg session per invocation. Require verified TLS and a
 * configured CA. Never forward the operator credential to an app runtime.
 * This adapter has no environment or platform-database fallback. */
export function createStandalonePostgresAdminConnect(input: StandalonePostgresAdminEndpoint): AdminConnect {
  assertEndpoint(input);
  const endpoint = Object.freeze({...input});
  return async (database, run) => {
    if (database !== "postgres" && !/^zb_[a-f0-9]{40}$/.test(database)) throw new AppDatabaseProvisionFault("APP_DATABASE_ADMIN_TARGET_INVALID");
    const client = new Client({
      host:endpoint.host, port:endpoint.port, database, user:endpoint.username, password:endpoint.password,
      ssl:{ca:endpoint.caPem,rejectUnauthorized:true,checkServerIdentity:(_host,cert)=>checkServerIdentity(endpoint.host,cert)},
      connectionTimeoutMillis:5000, statement_timeout:15000, lock_timeout:10000,
      application_name:"zoebuild-independent-postgres-admin", options:"-c search_path=pg_catalog,public",
    });
    // An idle transport failure must not crash the platform process. Queries
    // on that session still reject; the journal treats ambiguous DDL as unsafe.
    client.on("error",()=>{});
    try {
      try { await client.connect(); }
      catch { throw new AppDatabaseProvisionFault("APP_DATABASE_ADMIN_UNAVAILABLE"); }
      return await run({query:async(sql,values)=>{
        try {const result=await client.query(sql,values);return {rows:result.rows as Record<string,unknown>[]};}
        catch {throw new AppDatabaseProvisionFault("APP_DATABASE_ADMIN_QUERY_FAILED");}
      }});
    } finally {
      try {await client.end();}
      catch {throw new AppDatabaseProvisionFault("APP_DATABASE_ADMIN_CLOSE_UNCONFIRMED");}
    }
  };
}
