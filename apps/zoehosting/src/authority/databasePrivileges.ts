import type {PrismaClient} from "@zoeskoul/db";

type Db=Pick<PrismaClient,"$queryRaw">;
export type HostingProcess="api"|"worker";

// Configuration guard. Do not allow connection-string or libpq override
// variables to turn the private service into a different DB identity.
export function hostingDatabaseUrl(env:Readonly<Record<string,string|undefined>>,mode:HostingProcess):URL {
 if(Object.keys(env).some(k=>/^(?:PG|ADMIN_DATABASE_URL$|WEB_DATABASE_URL$|DIRECT_URL$|MIGRATION_DATABASE_URL$)/.test(k)))throw Error("HOSTING_DATABASE_OVERRIDE");
 if(Object.keys(env).some(k=>/^ZOEBUILD_APP_DB_(ADMIN_|RECOVERY_)|^ZOEBUILD_SECRET_MASTER_KEY_B64$|^ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET$|^ZOEHOSTING_JOURNAL_PASSWORD$/.test(k)||mode==="api"&&k==="ZOEHOSTING_DELEGATE_SECRET"))throw Error(mode==="api"?"HOSTING_API_CREDENTIAL_SCOPE":"HOSTING_WORKER_CREDENTIAL_SCOPE");
 const url=new URL(env.DATABASE_URL??"");
 if(url.protocol!=="postgresql:"||url.username!=="zoehosting_"+mode||!url.password||url.search||url.hash)throw Error("HOSTING_DATABASE_SCOPE");
 return url;
}

// Read-only startup and readiness observation. No broad grants are added to
// make an unqualified worker green. Existing product roles are unaffected.
export async function hostingDatabasePrivileges(db:Db,mode:HostingProcess):Promise<boolean>{
 const rows=await db.$queryRaw<Array<{ok:boolean}>>`SELECT
  current_user=${"zoehosting_"+mode} AND session_user=current_user AND
  EXISTS(SELECT FROM pg_catalog.pg_roles r WHERE r.rolname=current_user AND r.rolcanlogin
    AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls OR r.rolinherit)
    AND r.rolconnlimit=10 AND NOT EXISTS(SELECT FROM pg_catalog.pg_auth_members m WHERE m.member=r.oid OR m.roleid=r.oid)) AND
  NOT pg_catalog.has_schema_privilege('public','CREATE') AND NOT pg_catalog.has_database_privilege(current_database(),'CREATE') AND
  EXISTS(SELECT FROM pg_catalog.pg_trigger t WHERE t.tgrelid='public."BuildRun"'::regclass
    AND t.tgname='BuildRun_zoehosting_command_scope' AND t.tgenabled IN ('O','A') AND NOT t.tgisinternal
    AND t.tgfoid='public.hosting_guard_command_write()'::regprocedure) AND
  (SELECT count(*) FROM pg_catalog.pg_trigger WHERE tgrelid IN ('public."BuildRun"'::regclass,'public."BuildHostedPublicationOperation"'::regclass,
    'public."BuildHostedActivation"'::regclass,'public."BuildHostedHostname"'::regclass,'public."BuildCustomDomain"'::regclass)
    AND tgname='hosting_writer_fence' AND tgfoid='public.hosting_writer_fence()'::regprocedure AND tgenabled IN ('O','A'))=5 AND
  EXISTS(SELECT FROM pg_catalog.pg_trigger WHERE tgrelid='public."ZoeHostingAdmission"'::regclass AND tgname='hosting_pin_task'
    AND tgenabled IN ('O','A') AND tgfoid='public.hosting_pin_task()'::regprocedure) AND
  NOT pg_catalog.has_table_privilege('public."ZoeHostingTransition"','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AND
  NOT pg_catalog.has_any_column_privilege('public."ZoeHostingTransition"','SELECT,INSERT,UPDATE,REFERENCES') AND
  pg_catalog.has_function_privilege('public.hosting_delegate(uuid,text,text,text)','EXECUTE')=(current_user='zoehosting_worker') AND
  pg_catalog.has_function_privilege('public.hosting_lock_production_binding(uuid,text,text,integer,text,text,text,text,text,text)','EXECUTE')=(current_user='zoehosting_worker') AND
  pg_catalog.has_table_privilege('public."BuildRun"','SELECT') AND pg_catalog.has_table_privilege('public."BuildRun"','INSERT') AND
  pg_catalog.has_column_privilege('public."BuildRun"','status','UPDATE') AND
  NOT pg_catalog.has_any_column_privilege('public."BuildRun"','REFERENCES') AND
  NOT pg_catalog.has_table_privilege('public."BuildRun"','DELETE,TRUNCATE,TRIGGER,UPDATE') AND
  NOT EXISTS(SELECT FROM unnest(ARRAY['id','buildProjectId','provider','operation','model','createdAt']) AS col(name)
    WHERE pg_catalog.has_column_privilege('public."BuildRun"',col.name,'UPDATE')) AND
  NOT pg_catalog.has_table_privilege('public."BuildSecret"','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AND
  NOT pg_catalog.has_any_column_privilege('public."BuildSecret"','SELECT,INSERT,UPDATE,REFERENCES') AND
  NOT EXISTS(SELECT FROM unnest(ARRAY['CodeProject','CodeProjectRevision','User','Subscription','AiCreditLot','AiCreditWallet',
    'PlatformCapabilityPolicyRevision','PlatformCapabilityPolicyHead','PlatformResourceGrant']) AS protected(name)
    WHERE pg_catalog.has_table_privilege(format('public.%I',protected.name),'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR
      pg_catalog.has_any_column_privilege(format('public.%I',protected.name),'INSERT,UPDATE,REFERENCES')) AND
  NOT EXISTS(SELECT FROM unnest(CASE WHEN ${mode}='api' THEN ARRAY['BuildResource','BuildArtifact','BuildArtifactFile','BuildDeployment','BuildHostedActivation','BuildHostedPublicationOperation','BuildHostedHostname','PlatformResourceAccount','PlatformResourceReservation']
    ELSE ARRAY['BuildResource','BuildCustomDomain','ZoeHostingNonce'] END) AS protected(name)
    WHERE pg_catalog.has_table_privilege(format('public.%I',protected.name),'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR
      pg_catalog.has_any_column_privilege(format('public.%I',protected.name),'INSERT,UPDATE,REFERENCES')) AS ok`;
 return rows.length===1&&rows[0].ok===true;
}
