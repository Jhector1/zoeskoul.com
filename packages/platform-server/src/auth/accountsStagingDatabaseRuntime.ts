import {platformPostgres} from "@zoeskoul/app-config/postgres-policy";
import {mailProductionRuntimeConfigured,accountsStagingDatabaseLogin,accountsStagingConfigured,accountsStagingRequested,mailStagingRuntimeConfigured} from "@zoeskoul/app-config/accounts";

/** Do not trust an environment label as database evidence. Before any exchange
 * or durable session authority operation, verify the actual connected cluster. */
export async function assertAccountsStagingDatabase():Promise<void> {
  const production = process.env.NODE_ENV==="production" && !!process.env.ZOEMAIL_RUNTIME_LOGIN && !accountsStagingRequested();
  if(!production && !accountsStagingRequested())return;
  if(production ? !mailProductionRuntimeConfigured() : !accountsStagingConfigured())throw Error("ACCOUNTS_STAGING_CONFIG_INVALID");
  const {prisma}=await import("../prisma");
  const [row]=await prisma.$queryRaw<Array<{systemId:string;database:string;schema:string;role:string;port:number;replica:boolean}>>`
    SELECT system_identifier::text AS "systemId", current_database() AS database,
      current_schema() AS schema, current_user::text AS role, inet_server_port() AS port,
      pg_is_in_recovery() AS replica FROM pg_control_system()`;
  if(!row || row.systemId!==(production?process.env.ZOEMAIL_DB_SYSTEM_ID:process.env.ZOESKOUL_ACCOUNTS_STAGING_DB_SYSTEM_ID) ||
    row.database!=="zoeskoul" || row.schema!=="public" || row.role!==(production?process.env.ZOEMAIL_RUNTIME_LOGIN:accountsStagingDatabaseLogin()) ||
    row.port!==5432 || row.replica!==false)throw Error("ACCOUNTS_STAGING_DATABASE_INVALID");
  if(process.env.ZOEMAIL_RUNTIME_LOGIN){
    if(!production && !mailStagingRuntimeConfigured())throw Error("ACCOUNTS_STAGING_DATABASE_INVALID");
    const [mail]=await prisma.$queryRaw<Array<{ok:boolean}>>`
      SELECT session_user=current_user AND current_setting('server_version_num')::int/10000=${platformPostgres.major}::int
        AND EXISTS (SELECT FROM pg_roles WHERE rolname=current_user AND rolcanlogin AND rolinherit
          AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolreplication))
        AND row_security_active('public."MailTenant"'::regclass)
        AND row_security_active('public."MailPrivateObject"'::regclass)
        AND row_security_active('public."MailPublication"'::regclass)
        AND NOT has_any_column_privilege('"User"','SELECT,UPDATE')
        AND NOT has_any_column_privilege('"PlatformResourceGrant"','SELECT,INSERT,UPDATE')
        AND pg_has_role(current_user,'zoe_mail_runtime','MEMBER')
        AND NOT EXISTS (SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member
          WHERE r.rolname=current_user AND (m.roleid<>'zoe_mail_runtime'::regrole OR m.admin_option OR m.set_option OR NOT m.inherit_option))
        AND EXISTS (SELECT FROM public."MailTenant" WHERE id=${process.env.ZOEMAIL_BUSINESS!}
          AND enabled AND "runtimeLogin"=session_user) AS ok`;
    if(mail?.ok!==true)throw Error("ACCOUNTS_STAGING_DATABASE_INVALID");
  }
}
