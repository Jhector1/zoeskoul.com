import { describe, expect, it } from "vitest";
import { initialProductionRuntimeFenceBinding, type AdminConnect, type DatabasePlan } from "@zoeskoul/db";
import { ensureDevelopmentDatabase, ensureProductionDatabase, type DatabaseJournal, type JournalEntry } from "./standaloneDatabaseLifecycle";
const scope = { ownerId: "owner_a", projectId: "project_a", sourceVersion: 1 };
const fence = { applicationSystemId: "123", platformSystemId: "456", maintenanceDatabase: "postgres" };
function fixture(production=false) {
  let current: JournalEntry | undefined;
  let stored: DatabasePlan | undefined;
  let authorization = true, failJournal = false, failDdl = false, failFinish = false, revokeAfterBegin = false;
  const events: string[] = [], queries: string[] = [];
  let initialMarker:string|null=null, runtimeLogin=false, runtimeConnect=false;
  const journal: DatabaseJournal = {
    async begin(_scope, plan) {
      if (failJournal) throw Error("secret journal failure");
      if (current) return { created: false, entry: current };
      stored = plan;
      current = { resourceId: "resource_a", allocationId: plan.allocationId, state: "provisioning" };
      events.push("commit journal");
      if (revokeAfterBegin) authorization = false;
      return { created: true, entry: current };
    },
    async finish(_scope, entry) {
      if (failFinish) throw Error("secret finish failure");
      expect(entry).toEqual(current);
      current = { ...entry, state: "ready" };
      events.push("commit ready");
    },
  };
  const connect: AdminConnect = async (db, fn) => {
    expect(stored).toBeDefined();
    events.push("connect");
    if (failDdl) throw Error("private cluster details");
    return fn({ async query(sql) {
      queries.push(sql);
      if(stored){
        if(sql===`ALTER ROLE "${stored.runtimeRole}" LOGIN`)runtimeLogin=true;
        if(sql.startsWith("GRANT CONNECT ON DATABASE")&&sql.includes(`"${stored.runtimeRole}"`))runtimeConnect=true;
        if(sql.startsWith(`COMMENT ON ROLE "${stored.runtimeRole}"`))initialMarker=sql.split("'")[1]??null;
      }
      let row: Record<string,unknown> = {};
      if (sql.includes("pg_control_system")) row = { db, sid: "123", writable: true, admin: true, direct: true };
      else if (sql.includes("pg_try_advisory_lock")) row = { locked: true };
      else if (sql.includes("pg_advisory_unlock")) row = { unlocked: true };
      else if (sql.includes(" AS occupied")) row = { occupied: false };
      else if (sql.includes(" AS unsafe")) row = { unsafe: false };
      else if (sql.includes("AS marker")) row={login:runtimeLogin,connect:runtimeConnect,marker:initialMarker};
      else if (sql.includes("AS roles")) row={roles:true,independent:true,database_owned:true,schema_owned:true,db_connect:true,db_restricted:true,schema_usage:true,schema_restricted:true};
      else if (sql.includes("AS safe")) row={safe:true};
      else if (sql.includes("AS active")) row={active:"0"};
      return { rows: [row] };
    } });
  };
  const run = (sourceVersion=1) => production ? ensureProductionDatabase({ scope:{...scope,sourceVersion,environment:"production"}, fence, journal, connect, authorize: async () => authorization }) : ensureDevelopmentDatabase({ scope:{...scope,sourceVersion}, fence, journal, connect, authorize: async () => authorization });
  return { run, events, queries, runtime:()=>({login:runtimeLogin,connect:runtimeConnect,marker:initialMarker}), current: () => current, plan: () => stored, deny: () => { authorization = false; }, failJournal: () => { failJournal = true; }, failDdl: () => { failDdl = true; }, failFinish: () => { failFinish = true; }, revokeAfterBegin: () => { revokeAfterBegin = true; } };
}
describe("standalone database lifecycle", () => {
  it("journals before external DDL, returns only safe metadata, reuses ready allocation", async () => {
    const f = fixture(); expect(await f.run()).toEqual({ resourceId: "resource_a", state: "ready" });
    expect(f.events[0]).toBe("commit journal"); expect(f.events.at(-1)).toBe("commit ready");
    const n = f.events.length; const plan = f.plan(); await f.run(); expect(f.events.length).toBe(n); expect(f.plan()).toBe(plan);
  });
  it("denied admission never journals or connects", async () => { const f=fixture(); f.deny(); await expect(f.run()).rejects.toMatchObject({code:"APP_DATABASE_ADMISSION_DENIED"}); expect(f.events).toEqual([]); });
  it("journal failure never connects and hides internal errors", async () => { const f=fixture(); f.failJournal(); await expect(f.run()).rejects.toMatchObject({message:"APP_DATABASE_JOURNAL_UNAVAILABLE"}); expect(f.events).toEqual([]); });
  it("ambiguous DDL leaves journal intact and refuses retry", async () => { const f=fixture(); f.failDdl(); await expect(f.run()).rejects.toMatchObject({message:"APP_DATABASE_RECONCILIATION_REQUIRED"}); const n=f.events.length; const p=f.plan(); expect(f.current()?.state).toBe("provisioning"); await expect(f.run()).rejects.toMatchObject({code:"APP_DATABASE_RECONCILIATION_REQUIRED"}); expect(f.events.length).toBe(n); expect(f.plan()).toBe(p); });
  it("authorization revoked after journal prevents DDL", async () => { const f=fixture(); f.revokeAfterBegin(); await expect(f.run()).rejects.toMatchObject({code:"APP_DATABASE_RECONCILIATION_REQUIRED"}); expect(f.events).toEqual(["commit journal"]); });
  it("completion failure preserves the allocation without reporting success", async () => { const f=fixture(); f.failFinish(); await expect(f.run()).rejects.toMatchObject({code:"APP_DATABASE_RECONCILIATION_REQUIRED"}); expect(f.current()?.state).toBe("provisioning"); expect(f.events).not.toContain("commit ready"); });
  it("concurrent requests allocate at most once", async () => { const f=fixture(); const results=await Promise.allSettled([f.run(),f.run()]); expect(results.filter(x=>x.status==="fulfilled")).toHaveLength(1); expect(f.events.filter(x=>x==="commit journal")).toHaveLength(1); });
});

describe("persistent production allocation",()=>{
  it("provisions a separate production namespace and reuses the allocation across saved revisions",async()=>{
    const f=fixture(true);expect(await f.run()).toEqual({resourceId:"resource_a",state:"ready"});
    expect(f.plan()?.environment).toBe("production");expect(f.events[0]).toBe("commit journal");
    const plan=f.plan(),n=f.events.length;await f.run(2);expect(f.plan()).toBe(plan);expect(f.events.length).toBe(n);
  });
  it("keeps production runtime NOLOGIN and without CONNECT until publication",async()=>{
    const f=fixture(true);await f.run();const p=f.plan()!;
    expect(f.runtime()).toEqual({login:false,connect:false,marker:"zoebuild-runtime-fence-v1:"+initialProductionRuntimeFenceBinding(p.projectId,p.allocationId)});
    expect(f.queries).toContain(`GRANT CONNECT ON DATABASE "${p.database}" TO "${p.migrationRole}"`);
    expect(f.queries).not.toContain(`ALTER ROLE "${p.runtimeRole}" LOGIN`);
    const d=fixture();await d.run();expect(d.runtime()).toEqual({login:true,connect:true,marker:null});
  });
  it("requires a saved revision before admission",async()=>{const f=fixture(true);await expect(f.run(0)).rejects.toMatchObject({code:"APP_DATABASE_SCOPE_INVALID"});expect(f.events).toEqual([]);});
  it("does not retry ambiguous production DDL or rotate its stored secrets",async()=>{const f=fixture(true);f.failDdl();await expect(f.run()).rejects.toMatchObject({code:"APP_DATABASE_RECONCILIATION_REQUIRED"});const p=f.plan(),n=f.events.length;await expect(f.run()).rejects.toMatchObject({code:"APP_DATABASE_RECONCILIATION_REQUIRED"});expect(f.plan()).toBe(p);expect(f.events.length).toBe(n);});
  it("checks publication admission before creating any production journal",async()=>{const f=fixture(true);f.deny();await expect(f.run()).rejects.toMatchObject({code:"APP_DATABASE_ADMISSION_DENIED"});expect(f.events).toEqual([]);});
});
