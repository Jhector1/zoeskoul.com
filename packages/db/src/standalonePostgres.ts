import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";

/** Server-only provisioning primitive. No browser, model or platform DB connection
 * may call it. The caller must persist the plan's credentials in the existing
 * BuildSecret vault and journal the provisioning attempt before executing DDL. */
export type AppDatabaseEnvironment = "development" | "verification" | "production";
export type DatabasePlan = Readonly<{
  projectId: string; environment: AppDatabaseEnvironment; allocationId: string;
  database: string; migrationRole: string; runtimeRole: string;
  migrationPassword: string; runtimePassword: string;
}>;
export type AdminSession = { query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> };
export type AdminConnect = <T>(database: string, run: (session: AdminSession) => Promise<T>) => Promise<T>;
export type ClusterFence = Readonly<{ applicationSystemId: string; platformSystemId: string; maintenanceDatabase: string }>;

export class AppDatabaseProvisionFault extends Error {
  constructor(readonly code: string) { super(code); this.name = "AppDatabaseProvisionFault"; }
}
function requireThat(ok: unknown, code: string): asserts ok {
  if (!ok) throw new AppDatabaseProvisionFault(code);
}
export function deriveAppDatabaseNames(projectId: string, environment: AppDatabaseEnvironment, allocationId: string) {
  requireThat(typeof projectId === "string" && /^[A-Za-z0-9_-]{4,128}$/.test(projectId), "APP_DATABASE_INVALID_PROJECT");
  requireThat(["development", "verification", "production"].includes(environment), "APP_DATABASE_INVALID_ENVIRONMENT");
  requireThat(typeof allocationId === "string" && /^[a-f0-9]{32}$/.test(allocationId), "APP_DATABASE_INVALID_ALLOCATION");
  const id = createHash("sha256").update(JSON.stringify([projectId, environment, allocationId])).digest("hex").slice(0, 40);
  return { database: `zb_${id}`, migrationRole: `zb_${id}_m`, runtimeRole: `zb_${id}_r` };
}
export function createAppDatabasePlan(projectId: string, environment: AppDatabaseEnvironment, allocationId = randomBytes(16).toString("hex")): DatabasePlan {
  return Object.freeze({ projectId, environment, allocationId, ...deriveAppDatabaseNames(projectId, environment, allocationId),
    migrationPassword: randomBytes(32).toString("hex"), runtimePassword: randomBytes(32).toString("hex") });
}
function validatePlan(plan: DatabasePlan) {
  const expected = deriveAppDatabaseNames(plan.projectId, plan.environment, plan.allocationId);
  requireThat(plan.database === expected.database && plan.migrationRole === expected.migrationRole && plan.runtimeRole === expected.runtimeRole, "APP_DATABASE_INVALID_PLAN");
  requireThat(/^[a-f0-9]{64}$/.test(plan.migrationPassword) && /^[a-f0-9]{64}$/.test(plan.runtimePassword) && plan.migrationPassword !== plan.runtimePassword, "APP_DATABASE_INVALID_CREDENTIALS");
}
function validateFence(fence: ClusterFence) {
  requireThat(/^[0-9]{1,20}$/.test(fence.applicationSystemId) && /^[0-9]{1,20}$/.test(fence.platformSystemId) && fence.applicationSystemId !== fence.platformSystemId && fence.maintenanceDatabase === "postgres", "APP_DATABASE_CLUSTER_FENCE_REQUIRED");
}
function ident(s: string) { return '"' + s.replaceAll('"', '""') + '"'; }
// PostgreSQL accepts a SCRAM verifier in CREATE ROLE. Never put the cleartext
// password in an SQL statement; the verifier is also confidential.
function verifier(password: string) {
  const salt = randomBytes(16), iterations = 4096;
  const salted = pbkdf2Sync(password, salt, iterations, 32, "sha256");
  const client = createHmac("sha256", salted).update("Client Key").digest();
  const stored = createHash("sha256").update(client).digest("base64");
  const server = createHmac("sha256", salted).update("Server Key").digest("base64");
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${stored}:${server}`;
}
async function assertCluster(session: AdminSession, database: string, fence: ClusterFence) {
  const { rows } = await session.query(`SELECT current_database() AS db, system_identifier::text AS sid,
    NOT pg_is_in_recovery() AS writable, (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS admin,
    current_user=session_user AS direct FROM pg_control_system()`);
  const row = rows[0];
  requireThat(rows.length === 1 && row?.db === database && row.sid === fence.applicationSystemId && row.writable === true && row.admin === true && row.direct === true, "APP_DATABASE_CLUSTER_IDENTITY_MISMATCH");
}
async function assertNoForeignConnect(session: AdminSession, plan: ReturnType<typeof deriveAppDatabaseNames>) {
  const { rows } = await session.query(`SELECT EXISTS(SELECT 1 FROM pg_database WHERE datallowconn AND datname <> $1
    AND (has_database_privilege($2::name,oid,'CONNECT') OR has_database_privilege($3::name,oid,'CONNECT'))) AS unsafe`, [plan.database, plan.migrationRole, plan.runtimeRole]);
  requireThat(rows.length === 1 && rows[0]?.unsafe === false, "APP_DATABASE_FOREIGN_CONNECT_DENIED");
}
async function withAdminLock<T>(session: AdminSession, run: () => Promise<T>) {
  // Cluster-wide allocation serialization through the canonical maintenance DB.
  const { rows } = await session.query("SELECT pg_try_advisory_lock(99173621, 84001) AS locked");
  requireThat(rows.length === 1 && rows[0]?.locked === true, "APP_DATABASE_PROVISION_BUSY");
  try { return await run(); }
  finally {
    const result = await session.query("SELECT pg_advisory_unlock(99173621, 84001) AS unlocked");
    requireThat(result.rows.length === 1 && result.rows[0]?.unlocked === true, "APP_DATABASE_PROVISION_LOCK_UNCONFIRMED");
  }
}

/** Creates one independent logical database; it is deliberately not a retry
 * mechanism. Any existing allocation/ambiguous outcome must be reconciled from
 * durable resource metadata. It never drops databases, roles or user records.
 * AdminConnect must use a fresh dedicated session per callback, never pool
 * session state, and must not log SQL or credentials. */
export async function provisionIndependentDatabase(connect: AdminConnect, fence: ClusterFence, plan: DatabasePlan): Promise<void> {
  validateFence(fence); validatePlan(plan);
  const db = ident(plan.database), m = ident(plan.migrationRole), r = ident(plan.runtimeRole);
  let ddlStarted = false;
  try {
    await connect(fence.maintenanceDatabase, async admin => {
      await assertCluster(admin, fence.maintenanceDatabase, fence);
      await withAdminLock(admin, async () => {
        const { rows } = await admin.query(`SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname=$1) OR EXISTS(SELECT 1 FROM pg_roles WHERE rolname IN ($2,$3)) AS occupied`, [plan.database, plan.migrationRole, plan.runtimeRole]);
        requireThat(rows.length === 1 && rows[0]?.occupied === false, "APP_DATABASE_RECONCILIATION_REQUIRED");
        const publicAccess = await admin.query(`SELECT EXISTS(SELECT 1 FROM pg_database d,
          LATERAL aclexplode(COALESCE(d.datacl,acldefault('d',d.datdba))) a
          WHERE d.datallowconn AND a.grantee=0 AND a.privilege_type='CONNECT') AS unsafe`);
        requireThat(publicAccess.rows.length === 1 && publicAccess.rows[0]?.unsafe === false, "APP_DATABASE_CLUSTER_PUBLIC_CONNECT_DENIED");
        ddlStarted = true;
        // Both roles are NOLOGIN until every security fence has passed.
        await admin.query(`CREATE ROLE ${m} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD '${verifier(plan.migrationPassword)}'`);
        await admin.query(`CREATE ROLE ${r} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD '${verifier(plan.runtimePassword)}'`);
        await assertNoForeignConnect(admin, plan);
        await admin.query(`CREATE DATABASE ${db} TEMPLATE template0 ALLOW_CONNECTIONS false`);
        await admin.query(`REVOKE ALL ON DATABASE ${db} FROM PUBLIC`);
        await admin.query(plan.environment==="production"?`GRANT CONNECT ON DATABASE ${db} TO ${m}`:`GRANT CONNECT ON DATABASE ${db} TO ${m}, ${r}`);
        await admin.query(`ALTER DATABASE ${db} ALLOW_CONNECTIONS true`);
        await connect(plan.database, async target => {
          await assertCluster(target, plan.database, fence);
          await target.query("BEGIN");
          try {
            await target.query("REVOKE ALL ON SCHEMA public FROM PUBLIC");
            await target.query(`ALTER SCHEMA public OWNER TO ${m}`);
            await target.query(`GRANT USAGE ON SCHEMA public TO ${r}`);
            // No blanket runtime DML/default privileges: migration history must
            // never be writable by a deployed application role. The verified
            // migration completion path reconciles individual owned objects.
            await target.query(`ALTER DEFAULT PRIVILEGES FOR ROLE ${m} REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC`);
            await target.query("COMMIT");
          } catch (error) { await target.query("ROLLBACK"); throw error; }
        });
        await assertNoForeignConnect(admin, plan);
        // A production allocation starts fenced; its runtime credential cannot
        // connect until a verified publication explicitly opens it.
        await admin.query("BEGIN");
        try {
          await admin.query(`ALTER ROLE ${m} LOGIN`);
          if(plan.environment==="production") {
            await admin.query(`COMMENT ON ROLE ${r} IS '${runtimeFenceMarker}${initialProductionRuntimeFenceBinding(plan.projectId,plan.allocationId)}'`);
          } else await admin.query(`ALTER ROLE ${r} LOGIN`);
          await admin.query("COMMIT");
        } catch (error) { await admin.query("ROLLBACK"); throw error; }
      });
    });
    if(plan.environment==="production"){
      const state=await observeProductionRuntimeFence(connect,fence,plan);
      requireThat(state.state==="suspended"&&state.binding===initialProductionRuntimeFenceBinding(plan.projectId,plan.allocationId),"APP_DATABASE_RUNTIME_FENCE_UNCONFIRMED");
    }
  } catch (error) {
    // Do not expose driver errors containing SQL, credentials or infrastructure.
    if (ddlStarted) throw new AppDatabaseProvisionFault("APP_DATABASE_RECONCILIATION_REQUIRED");
    if (error instanceof AppDatabaseProvisionFault) throw error;
    throw new AppDatabaseProvisionFault("APP_DATABASE_ADMIN_UNAVAILABLE");
  }
}

/** Runtime grants are derived from the actual isolated catalog after a verified
 * migration, not a model-supplied list or blanket default ACL. Prisma metadata
 * remains inaccessible. The same read-only check gates credential admission. */
export type RuntimePrivilegeScope = Readonly<{projectId:string;environment:AppDatabaseEnvironment;allocationId:string}>;
type RuntimeNames = ReturnType<typeof deriveAppDatabaseNames>;
async function assertRuntimeRoleScope(session:AdminSession,names:RuntimeNames,runtimeSuspended=false) {
  await assertNoForeignConnect(session,names);
  const {rows}=await session.query(`SELECT
    (SELECT count(*)=2 FROM pg_roles WHERE rolname IN ($1,$2)
      AND rolcanlogin = (rolname=$1 OR NOT $3::boolean) AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole
      AND NOT rolinherit AND NOT rolreplication AND NOT rolbypassrls) AS roles,
    NOT EXISTS(SELECT 1 FROM pg_auth_members a JOIN pg_roles r ON r.oid=a.member WHERE r.rolname IN ($1,$2)) AS independent,
    EXISTS(SELECT 1 FROM pg_database WHERE datname=current_database() AND pg_get_userbyid(datdba)=current_user) AS database_owned,
    EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='public' AND pg_get_userbyid(nspowner)=$1) AS schema_owned,
    (has_database_privilege($2::name,current_database(),'CONNECT') = (NOT $3::boolean)) AS db_connect,
    NOT has_database_privilege($2::name,current_database(),'CREATE,TEMPORARY') AS db_restricted,
    has_schema_privilege($2::name,'public','USAGE') AS schema_usage,
    NOT has_schema_privilege($2::name,'public','CREATE') AS schema_restricted`,[names.migrationRole,names.runtimeRole,runtimeSuspended]);
  requireThat(rows.length===1&&["roles","independent","database_owned","schema_owned","db_connect","db_restricted","schema_usage","schema_restricted"].every(k=>rows[0]?.[k]===true),"APP_DATABASE_RUNTIME_SCOPE_INVALID");
}
async function runtimeCatalog(session:AdminSession,names:RuntimeNames) {
  const {rows}=await session.query(`SELECT c.relname AS name,c.relkind::text AS kind,
    pg_get_userbyid(c.relowner)=$1 AS owned,
    CASE WHEN c.relkind='S' THEN has_sequence_privilege($2::name,c.oid,'USAGE') AND has_sequence_privilege($2::name,c.oid,'SELECT')
    ELSE has_table_privilege($2::name,c.oid,'SELECT') AND has_table_privilege($2::name,c.oid,'INSERT') AND has_table_privilege($2::name,c.oid,'UPDATE') AND has_table_privilege($2::name,c.oid,'DELETE') END AS required,
    CASE WHEN c.relkind='S' THEN has_sequence_privilege($2::name,c.oid,'UPDATE,USAGE WITH GRANT OPTION,SELECT WITH GRANT OPTION')
    ELSE has_table_privilege($2::name,c.oid,'TRUNCATE,REFERENCES,TRIGGER,SELECT WITH GRANT OPTION,INSERT WITH GRANT OPTION,UPDATE WITH GRANT OPTION,DELETE WITH GRANT OPTION') OR has_any_column_privilege($2::name,c.oid,'REFERENCES,SELECT WITH GRANT OPTION,INSERT WITH GRANT OPTION,UPDATE WITH GRANT OPTION') END AS excessive,
    CASE WHEN c.relkind='S' THEN has_sequence_privilege($2::name,c.oid,'USAGE,SELECT,UPDATE')
    ELSE has_table_privilege($2::name,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege($2::name,c.oid,'SELECT,INSERT,UPDATE,REFERENCES') END AS any_access
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p','S') ORDER BY c.relname`,[names.migrationRole,names.runtimeRole]);
  const seen=new Set<string>();
  const objects=rows.map(row=>{
    requireThat(typeof row.name==="string"&&row.name.length>0&&Buffer.byteLength(row.name,"utf8")<=63&&!row.name.includes("\0")&&!seen.has(row.name)&&["r","p","S"].includes(String(row.kind))&&row.owned===true&&typeof row.required==="boolean"&&typeof row.excessive==="boolean"&&typeof row.any_access==="boolean","APP_DATABASE_RUNTIME_OBJECT_NOT_OWNED");
    seen.add(row.name);
    const protectedObject=/^(?:_prisma_|__drizzle)/i.test(row.name);
    requireThat(!row.excessive&&(!protectedObject||!row.any_access),"APP_DATABASE_RUNTIME_PRIVILEGE_EXCESSIVE");
    return {name:row.name,kind:row.kind,required:row.required,protectedObject};
  });
  requireThat(objects.some(o=>o.name==="_prisma_migrations"&&o.kind==="r"),"APP_DATABASE_MIGRATION_HISTORY_REQUIRED");
  return objects;
}
async function grantRuntimeCatalogObjects(session:AdminSession,names:RuntimeNames,objects:Awaited<ReturnType<typeof runtimeCatalog>>) {
  for(const object of objects){
    if(object.protectedObject||object.required)continue;
    await session.query(`GRANT ${object.kind==="S"?"USAGE, SELECT ON SEQUENCE":"SELECT, INSERT, UPDATE, DELETE ON TABLE"} public.${ident(object.name)} TO ${ident(names.runtimeRole)}`);
  }
}
async function withRuntimePrivilegeTransaction(connect:AdminConnect,fence:ClusterFence,scope:RuntimePrivilegeScope,write: boolean,runtimeSuspended:boolean,run:(session:AdminSession,names:RuntimeNames)=>Promise<void>) {
  validateFence(fence);
  const names=deriveAppDatabaseNames(scope.projectId,scope.environment,scope.allocationId);
  try {
    await connect(names.database,async session=>{
      await assertCluster(session,names.database,fence);
      await session.query(write?"BEGIN":"BEGIN READ ONLY");
      try {
        await session.query("SET LOCAL search_path=pg_catalog");
        if(write){
          const lock=await session.query("SELECT pg_try_advisory_xact_lock(99173621,84002) AS locked");
          requireThat(lock.rows.length===1&&lock.rows[0]?.locked===true,"APP_DATABASE_RUNTIME_GRANT_BUSY");
          const active=await session.query("SELECT count(*)::text AS active FROM pg_stat_activity WHERE datname=$1 AND usename=ANY($2::text[])",[names.database,[names.migrationRole,names.runtimeRole]]);
          requireThat(active.rows.length===1&&active.rows[0]?.active==="0","APP_DATABASE_RUNTIME_GRANT_BUSY");
        }
        await assertRuntimeRoleScope(session,names,runtimeSuspended);
        await run(session,names);
        await session.query(write?"COMMIT":"ROLLBACK");
      }catch(error){await session.query("ROLLBACK");throw error;}
    });
  }catch(error){if(error instanceof AppDatabaseProvisionFault)throw error;throw new AppDatabaseProvisionFault("APP_DATABASE_RUNTIME_GRANT_UNCONFIRMED");}
}
/** Only a trusted migration-completion caller with an exclusive durable attempt
 * may mutate ACLs. verifyHistory runs inside this transaction as migration role;
 * no generated SQL is executed as administrator. Never replays a migration. */
export async function reconcileIndependentRuntimePrivileges(connect:AdminConnect,fence:ClusterFence,scope:RuntimePrivilegeScope,authorize:()=>Promise<boolean>,verifyHistory:(session:AdminSession)=>Promise<void>,runtimeSuspended=false):Promise<void>{
  requireThat(!runtimeSuspended||scope.environment==="development"||scope.environment==="production","APP_DATABASE_RUNTIME_SCOPE_INVALID");
  requireThat(await authorize()===true,"APP_DATABASE_RUNTIME_GRANT_DENIED");
  await withRuntimePrivilegeTransaction(connect,fence,scope,true,runtimeSuspended,async(session,names)=>{
    await session.query(`SET LOCAL ROLE ${ident(names.migrationRole)}`);
    await verifyHistory(session);
    await session.query("RESET ROLE");
    requireThat(await authorize()===true,"APP_DATABASE_RUNTIME_GRANT_DENIED");
    const objects=await runtimeCatalog(session,names);
    await grantRuntimeCatalogObjects(session,names,objects);
    const verified=await runtimeCatalog(session,names);
    requireThat(JSON.stringify(objects.map(({name,kind})=>({name,kind})))===JSON.stringify(verified.map(({name,kind})=>({name,kind})))&&verified.every(o=>o.protectedObject||o.required),"APP_DATABASE_RUNTIME_PRIVILEGES_MISSING");
    requireThat(await authorize()===true,"APP_DATABASE_RUNTIME_GRANT_DENIED");
  });
}
/** Read-only, no implicit grants during preview or credential resolution. */
export async function assertIndependentRuntimePrivileges(connect:AdminConnect,fence:ClusterFence,scope:RuntimePrivilegeScope,runtimeSuspended=false):Promise<void>{
  requireThat(!runtimeSuspended||scope.environment==="development"||scope.environment==="production","APP_DATABASE_RUNTIME_SCOPE_INVALID");
  await withRuntimePrivilegeTransaction(connect,fence,scope,false,runtimeSuspended,async(session,names)=>{
    requireThat((await runtimeCatalog(session,names)).every(o=>o.protectedObject||o.required),"APP_DATABASE_RUNTIME_PRIVILEGES_MISSING");
  });
}

/** Permanently fence a discarded *verification* allocation, without deleting
 * it or changing its immutable allocation expiry. Caller has proved Runner
 * quiescence and exact abandoned journal identity. Never force-disconnect.
 * Repeating a partially committed fence is safe; it can never reopen login. */
export async function fenceIndependentVerificationDatabase(connect:AdminConnect,fence:ClusterFence,scope:Readonly<{projectId:string;allocationId:string}>):Promise<void>{
 validateFence(fence);
 const names=deriveAppDatabaseNames(scope.projectId,"verification",scope.allocationId);
 const db=ident(names.database),m=ident(names.migrationRole),r=ident(names.runtimeRole);
 const assertIdle=async(admin:AdminSession)=>{
  const {rows}=await admin.query("SELECT count(*)::text AS active FROM pg_stat_activity WHERE usename=ANY($1::text[])",[[names.migrationRole,names.runtimeRole]]);
  requireThat(rows.length===1&&rows[0]?.active==="0","APP_DATABASE_VERIFICATION_ROLE_SESSIONS_ACTIVE");
 };
 const assertClosed=async(admin:AdminSession)=>{
  const {rows}=await admin.query(`SELECT count(*)=2 AND bool_and(NOT rolcanlogin AND NOT has_database_privilege(rolname,$1::text,'CONNECT')) AS closed FROM pg_roles WHERE rolname IN ($2,$3)`,[names.database,names.migrationRole,names.runtimeRole]);
  requireThat(rows.length===1&&rows[0]?.closed===true,"APP_DATABASE_VERIFICATION_FENCE_UNCONFIRMED");
 };
 await connect(fence.maintenanceDatabase,async admin=>{
  await assertCluster(admin,fence.maintenanceDatabase,fence);
  await withAdminLock(admin,async()=>{
   await assertNoForeignConnect(admin,names);
   const {rows}=await admin.query(`SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname=$1 AND pg_get_userbyid(datdba)=current_user) AND (SELECT count(*) FROM pg_roles WHERE rolname IN ($2,$3) AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolinherit AND NOT rolreplication AND NOT rolbypassrls)=2 AND NOT EXISTS(SELECT 1 FROM pg_auth_members a JOIN pg_roles r ON r.oid=a.member WHERE r.rolname IN ($2,$3)) AS owned`,[names.database,names.migrationRole,names.runtimeRole]);
   requireThat(rows.length===1&&rows[0]?.owned===true,"APP_DATABASE_VERIFICATION_FENCE_UNCONFIRMED");
   await assertIdle(admin);
   await admin.query("BEGIN");
   try{
    await admin.query("SET LOCAL lock_timeout='2s'");await admin.query("SET LOCAL statement_timeout='5s'");
    await admin.query(`ALTER ROLE ${m} NOLOGIN`);await admin.query(`ALTER ROLE ${r} NOLOGIN`);
    await admin.query(`REVOKE CONNECT ON DATABASE ${db} FROM ${m}, ${r}`);
    await assertClosed(admin);await admin.query("COMMIT");
   }catch(error){await admin.query("ROLLBACK");throw error;}
   await assertClosed(admin);await assertIdle(admin);
  });
 });
}

/** Only a previously ready, durably retiring verification allocation may reach
 * this trusted caller. Never accepts a supplied database name or development
 * environment. No forced disconnect, DROP CASCADE, or blind retry. */
export async function retireIndependentVerificationDatabase(connect:AdminConnect,fence:ClusterFence,scope:Readonly<{projectId:string;allocationId:string}>):Promise<void>{
 validateFence(fence);
 const names=deriveAppDatabaseNames(scope.projectId,"verification",scope.allocationId);
 const db=ident(names.database),m=ident(names.migrationRole),r=ident(names.runtimeRole);
 try{
  await connect(fence.maintenanceDatabase,async admin=>{
   await assertCluster(admin,fence.maintenanceDatabase,fence);
   await withAdminLock(admin,async()=>{
    const result=await admin.query(`SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname=$1 AND pg_get_userbyid(datdba)=current_user) AND (SELECT count(*) FROM pg_roles WHERE rolname IN ($2,$3) AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls)=2 AS owned`,[names.database,names.migrationRole,names.runtimeRole]);
    requireThat(result.rows.length===1&&result.rows[0]?.owned===true,"APP_DATABASE_RECONCILIATION_REQUIRED");
    await admin.query("BEGIN");
    try{
     await admin.query(`ALTER ROLE ${m} NOLOGIN`);await admin.query(`ALTER ROLE ${r} NOLOGIN`);
     await admin.query(`ALTER DATABASE ${db} ALLOW_CONNECTIONS false`);
     await admin.query("COMMIT");
    }catch(error){await admin.query("ROLLBACK");throw error;}
    // PostgreSQL itself refuses DROP DATABASE when sessions remain. The executor
    // must first close its leases. Never drop/alter unrelated dependent objects.
    await admin.query(`DROP DATABASE ${db}`);
    await admin.query(`DROP ROLE ${m}, ${r}`);
    const absent=await admin.query(`SELECT NOT EXISTS(SELECT 1 FROM pg_database WHERE datname=$1) AND NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname IN ($2,$3)) AS absent`,[names.database,names.migrationRole,names.runtimeRole]);
    requireThat(absent.rows.length===1&&absent.rows[0]?.absent===true,"APP_DATABASE_RECONCILIATION_REQUIRED");
   });
  });
 }catch{throw new AppDatabaseProvisionFault("APP_DATABASE_RECONCILIATION_REQUIRED");}
}

/** Database-enforced runtime exclusion. The durable development journal must
 * be claimed before suspension; only a promoted exact journal may reopen it.
 * NOLOGIN + removal of CONNECT closes previously issued runtime credentials.
 * Never terminate a live transaction, reset a database or modify another role.
 * The migration role remains separate and is admitted by the existing Runner.
 */
export type DevelopmentRuntimeFenceScope=Readonly<{projectId:string;allocationId:string}>;
export type DevelopmentRuntimeFenceState=Readonly<{state:"open";binding:null}|{state:"suspended";binding:string}>;
const runtimeFenceMarker="zoebuild-runtime-fence-v1:";
/** The initial closed role is bound to its immutable allocation. This is a
 * correlation identifier, not a secret or permission to activate a release. */
export function initialProductionRuntimeFenceBinding(projectId:string,allocationId:string):string {
 deriveAppDatabaseNames(projectId,"production",allocationId);
 return createHash("sha256").update(JSON.stringify(["zoebuild-production-initial-fence-v1",projectId,allocationId])).digest("hex");
}
async function runtimeFenceState(session:AdminSession,names:RuntimeNames):Promise<DevelopmentRuntimeFenceState>{
 const {rows}=await session.query(`SELECT rolcanlogin AS login,has_database_privilege(rolname,current_database(),'CONNECT') AS connect,shobj_description(oid,'pg_authid') AS marker FROM pg_roles WHERE rolname=$1`,[names.runtimeRole]);
 const row=rows[0];requireThat(rows.length===1&&typeof row?.login==="boolean"&&row.login===row.connect,"APP_DATABASE_RUNTIME_FENCE_UNCONFIRMED");
 const suspended=!row.login;
 const binding=typeof row.marker==="string"&&row.marker.startsWith(runtimeFenceMarker)?row.marker.slice(runtimeFenceMarker.length):null;
 requireThat(suspended?binding!==null&&/^[a-f0-9]{64}$/.test(binding):row.marker===null,"APP_DATABASE_RUNTIME_FENCE_UNCONFIRMED");
 await assertRuntimeRoleScope(session,names,suspended);
 // Reject indirect role membership, PUBLIC/foreign CONNECT and prepared work.
 const check=await session.query(`SELECT NOT EXISTS(SELECT 1 FROM pg_auth_members a JOIN pg_roles r ON r.oid=a.roleid WHERE r.rolname IN ($1,$2)) AND NOT EXISTS(SELECT 1 FROM pg_roles r WHERE NOT r.rolsuper AND r.rolname NOT IN ($1,$2) AND has_database_privilege(r.oid,current_database(),'CONNECT')) AND NOT EXISTS(SELECT 1 FROM pg_database d,LATERAL aclexplode(COALESCE(d.datacl,acldefault('d',d.datdba))) a WHERE d.datname=current_database() AND a.grantee=0 AND a.privilege_type='CONNECT') AND NOT EXISTS(SELECT 1 FROM pg_prepared_xacts WHERE database=current_database()) AS safe`,[names.migrationRole,names.runtimeRole]);
 requireThat(check.rows.length===1&&check.rows[0]?.safe===true,"APP_DATABASE_RUNTIME_FENCE_UNCONFIRMED");
 if(suspended){
  const active=await session.query("SELECT count(*)::text AS active FROM pg_stat_activity WHERE datname=current_database() AND usename=$1",[names.runtimeRole]);
  requireThat(active.rows.length===1&&active.rows[0]?.active==="0","APP_DATABASE_RUNTIME_FENCE_BUSY");
 }
 return suspended?{state:"suspended",binding:binding!}:{state:"open",binding:null};
}
async function observePersistentRuntimeFence(connect:AdminConnect,fence:ClusterFence,scope:DevelopmentRuntimeFenceScope,environment:"development"|"production"):Promise<DevelopmentRuntimeFenceState>{
 validateFence(fence);const names=deriveAppDatabaseNames(scope.projectId,environment,scope.allocationId);
 return connect(names.database,async session=>{await assertCluster(session,names.database,fence);return runtimeFenceState(session,names);});
}
export function observeDevelopmentRuntimeFence(connect:AdminConnect,fence:ClusterFence,scope:DevelopmentRuntimeFenceScope){return observePersistentRuntimeFence(connect,fence,scope,"development");}
export function observeProductionRuntimeFence(connect:AdminConnect,fence:ClusterFence,scope:DevelopmentRuntimeFenceScope){return observePersistentRuntimeFence(connect,fence,scope,"production");}
/** State is committed independently of the platform journal. On ambiguous
 * failure the caller must keep its durable journal blocking runtime access.
 * No best-effort finally block reopens the database. Reopening requires the
 * caller's locked, exact promoted journal and a fresh history/ACL check.
 */
async function setPersistentRuntimeFence(connect:AdminConnect,fence:ClusterFence,scope:DevelopmentRuntimeFenceScope,environment:"development"|"production",target:"open"|"suspended",binding:string,authorize:()=>Promise<boolean>,verifyHistory?:(session:AdminSession)=>Promise<void>):Promise<void>{
 validateFence(fence);const names=deriveAppDatabaseNames(scope.projectId,environment,scope.allocationId);
 requireThat((target==="open"||target==="suspended")&&/^[a-f0-9]{64}$/.test(binding)&&await authorize()===true,"APP_DATABASE_RUNTIME_FENCE_DENIED");
 await connect(names.database,async session=>{
  await assertCluster(session,names.database,fence);await session.query("BEGIN");
  try{
   await session.query("SET LOCAL search_path=pg_catalog");
   const lock=await session.query("SELECT pg_try_advisory_xact_lock(99173621,84002) AS locked");
   requireThat(lock.rows.length===1&&lock.rows[0]?.locked===true,"APP_DATABASE_RUNTIME_FENCE_BUSY");
   const before=await runtimeFenceState(session,names);
   requireThat(await authorize()===true,"APP_DATABASE_RUNTIME_FENCE_DENIED");
   requireThat(before.state==="open"||before.binding===binding,"APP_DATABASE_RUNTIME_FENCE_UNCONFIRMED");
   if(environment==="production"&&target==="open"){
    // Production reopening is not an idempotent blind LOGIN operation. It
    // requires the exact suspended binding, a drained migration role, and
    // independently verified migration history and catalog-derived ACLs.
    requireThat(before.state==="suspended"&&before.binding===binding&&typeof verifyHistory==="function","APP_DATABASE_RUNTIME_FENCE_DENIED");
    const active=await session.query("SELECT count(*)::text AS active FROM pg_stat_activity WHERE datname=current_database() AND usename=ANY($1::text[])",[[names.runtimeRole,names.migrationRole]]);
    requireThat(active.rows.length===1&&active.rows[0]?.active==="0","APP_DATABASE_RUNTIME_FENCE_BUSY");
    await session.query(`SET LOCAL ROLE ${ident(names.migrationRole)}`);
    await verifyHistory(session);
    await session.query("RESET ROLE");
    requireThat((await runtimeCatalog(session,names)).every(o=>o.protectedObject||o.required),"APP_DATABASE_RUNTIME_PRIVILEGES_MISSING");
    requireThat(await authorize()===true,"APP_DATABASE_RUNTIME_FENCE_DENIED");
   }
   if(before.state!==target){
    if(target==="suspended"){
     // Runner drain is a prerequisite. Do not terminate active sessions.
     const active=await session.query("SELECT count(*)::text AS active FROM pg_stat_activity WHERE datname=current_database() AND usename=ANY($1::text[])",[ [names.runtimeRole,names.migrationRole] ]);
     requireThat(active.rows.length===1&&active.rows[0]?.active==="0","APP_DATABASE_RUNTIME_FENCE_BUSY");
     await session.query(`ALTER ROLE ${ident(names.runtimeRole)} NOLOGIN`);
     await session.query(`REVOKE CONNECT ON DATABASE ${ident(names.database)} FROM ${ident(names.runtimeRole)}`);
     await session.query(`COMMENT ON ROLE ${ident(names.runtimeRole)} IS '${runtimeFenceMarker}${binding}'`);
    }else{
     await session.query(`GRANT CONNECT ON DATABASE ${ident(names.database)} TO ${ident(names.runtimeRole)}`);
     await session.query(`ALTER ROLE ${ident(names.runtimeRole)} LOGIN`);
     await session.query(`COMMENT ON ROLE ${ident(names.runtimeRole)} IS NULL`);
    }
   }
   const after=await runtimeFenceState(session,names);
   requireThat(after.state===target&&after.binding===(target==="suspended"?binding:null)&&await authorize()===true,"APP_DATABASE_RUNTIME_FENCE_UNCONFIRMED");
   await session.query("COMMIT");
  }catch(error){await session.query("ROLLBACK");throw error;}
 });
 const after=await observePersistentRuntimeFence(connect,fence,scope,environment);
 requireThat(after.state===target&&after.binding===(target==="suspended"?binding:null)&&await authorize()===true,"APP_DATABASE_RUNTIME_FENCE_UNCONFIRMED");
}

/** Internal migration transaction; caller holds a durable publication claim.
 * Share the database-local lock with runtime reopening and ACL reconciliation.
 * Never return credentials or reopen the runtime. */
export async function withProductionMigrationTransaction<T>(connect:AdminConnect,fence:ClusterFence,scope:DevelopmentRuntimeFenceScope,binding:string,authorize:()=>Promise<boolean>,run:(session:AdminSession)=>Promise<T>):Promise<T>{
 validateFence(fence);const names=deriveAppDatabaseNames(scope.projectId,"production",scope.allocationId);
 requireThat(/^[a-f0-9]{64}$/.test(binding)&&await authorize()===true,"APP_DATABASE_RUNTIME_FENCE_DENIED");
 return connect(names.database,async session=>{
  await assertCluster(session,names.database,fence);
  await session.query("BEGIN");
  try{
   await session.query("SET LOCAL search_path=pg_catalog,public");
   await session.query("SET LOCAL standard_conforming_strings=on");
   await session.query("SET LOCAL lock_timeout='5s'");
   await session.query("SET LOCAL statement_timeout='15s'");
   const lock=await session.query("SELECT pg_try_advisory_xact_lock(99173621,84002) AS locked");
   requireThat(lock.rows.length===1&&lock.rows[0]?.locked===true,"APP_DATABASE_RUNTIME_FENCE_BUSY");
   const held=async()=>{
    const state=await runtimeFenceState(session,names);
    requireThat(state.state==="suspended"&&state.binding===binding&&await authorize()===true,"APP_DATABASE_RUNTIME_FENCE_DENIED");
    const active=await session.query("SELECT count(*)::text AS active FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()");
    requireThat(active.rows.length===1&&active.rows[0]?.active==="0","APP_DATABASE_RUNTIME_FENCE_BUSY");
   };
   await held();
   await session.query(`SET LOCAL ROLE ${ident(names.migrationRole)}`);
   const result=await run(session);
   await session.query("RESET ROLE");
   await held();
   await session.query("COMMIT");
   return result;
  }catch(error){await session.query("ROLLBACK");throw error;}
 });
}

export function setDevelopmentRuntimeFence(connect:AdminConnect,fence:ClusterFence,scope:DevelopmentRuntimeFenceScope,target:"open"|"suspended",binding:string,authorize:()=>Promise<boolean>){return setPersistentRuntimeFence(connect,fence,scope,"development",target,binding,authorize);}
/** Internal only: a durable publication/migration claim and runtime drain must
 * precede suspension. Reopening additionally requires a trusted exact history
 * verifier and ACL proof in the same transaction; no credentials are returned. */
export function suspendProductionRuntime(connect:AdminConnect,fence:ClusterFence,scope:DevelopmentRuntimeFenceScope,binding:string,authorize:()=>Promise<boolean>){return setPersistentRuntimeFence(connect,fence,scope,"production","suspended",binding,authorize);}
export function reopenProductionRuntime(connect:AdminConnect,fence:ClusterFence,scope:DevelopmentRuntimeFenceScope,binding:string,authorize:()=>Promise<boolean>,verifyHistory:(session:AdminSession)=>Promise<void>){return setPersistentRuntimeFence(connect,fence,scope,"production","open",binding,authorize,verifyHistory);}

/** Verify an already-open production database for unchanged-schema publication.
 * No suspension, LOGIN/CONNECT mutation, migration or session termination. */
export async function verifyOpenProductionRuntime(connect:AdminConnect,fence:ClusterFence,scope:DevelopmentRuntimeFenceScope,authorize:()=>Promise<boolean>,verifyHistory:(session:AdminSession)=>Promise<void>):Promise<void>{
 validateFence(fence);const names=deriveAppDatabaseNames(scope.projectId,"production",scope.allocationId);
 requireThat(await authorize()===true,"APP_DATABASE_RUNTIME_FENCE_DENIED");
 await connect(names.database,async session=>{
  await assertCluster(session,names.database,fence);await session.query("BEGIN READ ONLY");
  try{
   await session.query("SET LOCAL search_path=pg_catalog");
   const lock=await session.query("SELECT pg_try_advisory_xact_lock(99173621,84002) AS locked");
   requireThat(lock.rows.length===1&&lock.rows[0]?.locked===true,"APP_DATABASE_RUNTIME_FENCE_BUSY");
   const before=await runtimeFenceState(session,names);
   requireThat(before.state==="open"&&before.binding===null&&await authorize()===true,"APP_DATABASE_RUNTIME_FENCE_DENIED");
   await session.query(`SET LOCAL ROLE ${ident(names.migrationRole)}`);
   await verifyHistory(session);
   await session.query("RESET ROLE");
   requireThat((await runtimeCatalog(session,names)).every(o=>o.protectedObject||o.required),"APP_DATABASE_RUNTIME_PRIVILEGES_MISSING");
   const after=await runtimeFenceState(session,names);
   requireThat(after.state==="open"&&after.binding===null&&await authorize()===true,"APP_DATABASE_RUNTIME_FENCE_UNCONFIRMED");
   await session.query("COMMIT");
  }catch(error){await session.query("ROLLBACK");throw error;}
 });
}

/** Trusted, journal-bound online migration primitive. Only the canonical
 * additive planner may invoke run. Keep existing runtime connections open;
 * commit migration history and new-object ACLs together. Never repair missing
 * pre-existing privileges implicitly and never expose migration credentials. */
export async function withOpenProductionAdditiveMigrationTransaction(connect:AdminConnect,fence:ClusterFence,scope:DevelopmentRuntimeFenceScope,authorize:()=>Promise<boolean>,run:(session:AdminSession)=>Promise<void>):Promise<void>{
 validateFence(fence);const names=deriveAppDatabaseNames(scope.projectId,"production",scope.allocationId);
 requireThat(await authorize()===true,"APP_DATABASE_RUNTIME_FENCE_DENIED");
 await connect(names.database,async session=>{
  await assertCluster(session,names.database,fence);await session.query("BEGIN");
  try{
   await session.query("SET LOCAL search_path=pg_catalog,public");
   await session.query("SET LOCAL standard_conforming_strings=on");
   await session.query("SET LOCAL lock_timeout='5s'");
   await session.query("SET LOCAL statement_timeout='15s'");
   const lock=await session.query("SELECT pg_try_advisory_xact_lock(99173621,84002) AS locked");
   requireThat(lock.rows.length===1&&lock.rows[0]?.locked===true,"APP_DATABASE_RUNTIME_FENCE_BUSY");
   const held=async()=>{
    const state=await runtimeFenceState(session,names);
    requireThat(state.state==="open"&&state.binding===null&&await authorize()===true,"APP_DATABASE_RUNTIME_FENCE_DENIED");
    const active=await session.query("SELECT count(*)::text AS active FROM pg_stat_activity WHERE datname=current_database() AND usename=$1",[names.migrationRole]);
    requireThat(active.rows.length===1&&active.rows[0]?.active==="0","APP_DATABASE_RUNTIME_FENCE_BUSY");
   };
   await held();
   const before=await runtimeCatalog(session,names);
   requireThat(before.every(o=>o.protectedObject||o.required),"APP_DATABASE_RUNTIME_PRIVILEGES_MISSING");
   await session.query(`SET LOCAL ROLE ${ident(names.migrationRole)}`);
   await run(session);
   await session.query("RESET ROLE");
   await held();
   const after=await runtimeCatalog(session,names);
   requireThat(before.every(o=>after.some(n=>n.name===o.name&&n.kind===o.kind&&n.required===o.required&&n.protectedObject===o.protectedObject)),"APP_DATABASE_RUNTIME_OBJECT_CHANGED");
   const additions=after.filter(o=>!before.some(n=>n.name===o.name));
   requireThat(additions.every(o=>!o.protectedObject),"APP_DATABASE_RUNTIME_OBJECT_CHANGED");
   await grantRuntimeCatalogObjects(session,names,additions);
   const verified=await runtimeCatalog(session,names);
   requireThat(JSON.stringify(after.map(({name,kind})=>({name,kind})))===JSON.stringify(verified.map(({name,kind})=>({name,kind})))&&verified.every(o=>o.protectedObject||o.required),"APP_DATABASE_RUNTIME_PRIVILEGES_MISSING");
   await held();
   await session.query("COMMIT");
  }catch(error){await session.query("ROLLBACK");throw error;}
 });
}
