import {disposable,isolatedBillingClient} from "./isolatedBillingClient.fixture";
import { createHash, randomBytes } from "node:crypto";
import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
vi.mock("server-only",()=>({}));
const migration="20261130200000_builder_catalog_revision";
const enabled=disposable || process.env.RESOURCE_PG_ACCEPTANCE==="LOCAL_55432_LEARNOIR";
async function localClient(){
 if(disposable)return isolatedBillingClient();
 const url=new URL(process.env.DATABASE_URL??"");
 if(!["postgresql:","postgres:"].includes(url.protocol)||!["localhost","127.0.0.1","[::1]"].includes(url.hostname)||url.port!=="55432"||url.pathname!=="/learnoir_db"||(url.searchParams.get("schema")??"public")!=="public"||url.searchParams.has("options"))throw Error("CATALOG_ACCEPTANCE_REFUSED_URL");
 const {getPrismaClient}=await import("@zoeskoul/db");const db=getPrismaClient();
 try{
  const [row]=await db.$queryRaw<Array<{db:string;schema:string;addr:string;port:number;replica:boolean}>>`SELECT current_database() AS db,current_schema() AS schema,host(inet_server_addr()) AS addr,inet_server_port() AS port,pg_is_in_recovery() AS replica`;
  expect(row).toMatchObject({db:"learnoir_db",schema:"public",port:55432,replica:false});expect(["127.0.0.1","::1"]).toContain(row.addr);return db;
 }catch(e){await db.$disconnect();throw e;}
}
describe.runIf(enabled)("Builder catalog local PostgreSQL",()=>{
 it("preflight: only catalog migration may be pending",async()=>{
  const db=await localClient();try{
   const rows=await db.$queryRaw<Array<{migration_name:string;finished_at:Date|null;rolled_back_at:Date|null}>>`SELECT migration_name,finished_at,rolled_back_at FROM public._prisma_migrations`;
   expect(rows.filter(r=>!r.finished_at&&!r.rolled_back_at)).toHaveLength(0);
   const applied=new Set(rows.filter(r=>r.finished_at&&!r.rolled_back_at).map(r=>r.migration_name));
   const dirs=(await readdir(resolve(process.cwd(),"packages/db/prisma/migrations"),{withFileTypes:true})).filter(d=>d.isDirectory()).map(d=>d.name);
   expect(dirs).toContain(migration);expect([...applied].filter(n=>!dirs.includes(n))).toEqual([]);expect(dirs.filter(n=>!applied.has(n)).every(n=>n===migration)).toBe(true);
  }finally{await db.$disconnect();}
 },30000);
 it("persistence: concurrent replay inserts one immutable draft revision",async()=>{
  const db=await localClient();const nonce=randomBytes(8).toString("hex");
  const plans=["basic","intermediate","advanced"].map((key,i)=>({key,state:"draft",priceId:`price_fixture_${key}_${nonce}`,monthlyCredits:String((i+1)*500),nativeStorageBytes:String(BigInt(i+1)*1073741824n)}));
  const id=createHash("sha256").update(JSON.stringify(plans)).digest("hex");
  try{
   const results=await Promise.all(Array.from({length:4},()=>db.platformBuilderCatalogRevision.createMany({data:[{id,plans}],skipDuplicates:true})));
   expect(results.map(r=>r.count).reduce((a,b)=>a+b,0)).toBe(1);
   expect((await db.platformBuilderCatalogRevision.findUniqueOrThrow({where:{id}})).plans).toEqual(plans);
   expect(await db.platformBuilderCatalogRevision.count({where:{id}})).toBe(1);
  }finally{try{await db.platformBuilderCatalogRevision.deleteMany({where:{id}});}finally{await db.$disconnect();}}
 },30000);
});
