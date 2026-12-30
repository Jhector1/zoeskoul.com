import {disposable,isolatedBillingClient} from "./isolatedBillingClient.fixture";
import {describe,it,expect,vi} from "vitest";
import {readdir} from "node:fs/promises";
import {resolve} from "node:path";
import {BUILDER_CAPABILITY_KEYS,BUILDER_CAPABILITY_PLANS,readBuilderCapabilityRevision,publishBuilderCapabilityRevision,type BuilderCapabilityKey,type BuilderCapabilityPlan} from "./platformCapabilityPolicy";
vi.mock("server-only",()=>({}));
const action=disposable?"PREFLIGHT":process.env.ZOEBUILD_LOCAL_CAPABILITY_ACTION;
const enabled=action==="READ"||action==="SET"||action==="PREFLIGHT";
describe.runIf(enabled)("Local development capability operator",()=>{
 it("runs only against the verified local database",async()=>{
  if(!disposable){
 const url=new URL(process.env.DATABASE_URL??"");
  expect(["postgres:","postgresql:"]).toContain(url.protocol);
  expect(["localhost","127.0.0.1","[::1]"]).toContain(url.hostname);
  expect(url.port).toBe("55432");expect(url.pathname).toBe("/learnoir_db");
  expect(url.searchParams.get("schema")??"public").toBe("public");expect(url.searchParams.has("options")).toBe(false);
  }
 const {getPrismaClient}=await import("@zoeskoul/db");const db=disposable?await isolatedBillingClient():getPrismaClient();
  try{
   if(!disposable){
 const [identity]=await db.$queryRaw<Array<{db:string;schema:string;addr:string;port:number;replica:boolean}>>`SELECT current_database() AS db,current_schema() AS schema,host(inet_server_addr()) AS addr,inet_server_port() AS port,pg_is_in_recovery() AS replica`;
   expect(identity).toMatchObject({db:"learnoir_db",schema:"public",port:55432,replica:false});expect(["127.0.0.1","::1"]).toContain(identity?.addr);}
   if(action==="PREFLIGHT"){
    const rows=await db.$queryRaw<Array<{migration_name:string;finished_at:Date|null;rolled_back_at:Date|null}>>`SELECT migration_name,finished_at,rolled_back_at FROM public._prisma_migrations`;
    expect(rows.filter(r=>!r.finished_at&&!r.rolled_back_at)).toHaveLength(0);
    const applied=new Set(rows.filter(r=>r.finished_at&&!r.rolled_back_at).map(r=>r.migration_name));
    const dirs=(await readdir(resolve(process.cwd(),"packages/db/prisma/migrations"),{withFileTypes:true})).filter(d=>d.isDirectory()).map(d=>d.name);
    const next="20261201130000_platform_capability_policy";
    expect(dirs).toContain(next);expect([...applied].filter(n=>!dirs.includes(n))).toEqual([]);
    expect(dirs.filter(n=>!applied.has(n))).toEqual(applied.has(next)?[]:[next]);
    console.log("LOCAL_CAPABILITY_MIGRATION_PREFLIGHT=PASS");return;
   }
   let active=await readBuilderCapabilityRevision(db);
   if(action==="SET"){
    expect(process.env.ZOEBUILD_LOCAL_CAPABILITY_CONFIRM).toBe("PUBLISH_LOCAL_ONLY");
    const expected=process.env.ZOEBUILD_LOCAL_CAPABILITY_EXPECTED_REVISION??"";
    expect(expected).toBe(active.id);
    const plan=process.env.ZOEBUILD_LOCAL_CAPABILITY_PLAN as BuilderCapabilityPlan|"global";
    const feature=process.env.ZOEBUILD_LOCAL_CAPABILITY_FEATURE as BuilderCapabilityKey;
    const value=process.env.ZOEBUILD_LOCAL_CAPABILITY_VALUE;
    expect(["global",...BUILDER_CAPABILITY_PLANS]).toContain(plan);expect(BUILDER_CAPABILITY_KEYS).toContain(feature);expect(["true","false"]).toContain(value);
    const c=active.configuration;
    const switches={...(plan==="global"?c.global:c.plans[plan]),[feature]:value==="true"};
    const configuration=plan==="global"?{...c,global:switches}:{...c,plans:{...c.plans,[plan]:switches}};
    active=await publishBuilderCapabilityRevision({client:db,expectedRevisionId:expected,actorId:"local-development-operator",configuration});
    expect((await readBuilderCapabilityRevision(db)).id).toBe(active.id);
    console.log("LOCAL_CAPABILITY_PUBLICATION=PASS");
   }
   console.log("CAPABILITY_POLICY="+JSON.stringify(active));
   console.log("STRIPE_WRITES=0");console.log("AI_PROVIDER_CALLS=0");
  }finally{await db.$disconnect();}
 },30000);
});
