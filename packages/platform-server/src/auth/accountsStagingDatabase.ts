import "server-only";
import {expectedDatabaseLogin,accountsStagingConfigured,accountsStagingRequested} from "@zoeskoul/app-config/accounts";

/** Do not trust an environment label as database evidence. Before any exchange
 * or durable session authority operation, verify the actual connected cluster. */
export async function assertAccountsStagingDatabase():Promise<void> {
  if(!accountsStagingRequested())return;
  if(!accountsStagingConfigured())throw Error("ACCOUNTS_STAGING_CONFIG_INVALID");
  const {prisma}=await import("../prisma");
  const [row]=await prisma.$queryRaw<Array<{systemId:string;database:string;schema:string;role:string;port:number;replica:boolean}>>`
    SELECT system_identifier::text AS "systemId", current_database() AS database,
      current_schema() AS schema, current_user::text AS role, inet_server_port() AS port,
      pg_is_in_recovery() AS replica FROM pg_control_system()`;
  if(!row || row.systemId!==process.env.ZOESKOUL_ACCOUNTS_STAGING_DB_SYSTEM_ID ||
    row.database!=="zoeskoul" || row.schema!=="public" || row.role!==expectedDatabaseLogin() ||
    row.port!==5432 || row.replica!==false)throw Error("ACCOUNTS_STAGING_DATABASE_INVALID");
}
