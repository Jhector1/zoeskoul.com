import {describe,expect,it,vi,beforeEach} from "vitest";
import {createHash} from "node:crypto";
import {applyTrustedAdditiveMigration} from "./standaloneTrustedAdditiveApply";
import type {ExistingDataObservation,ExistingDataEvidence} from "./standaloneDevelopmentDataPreservation";
import type {AdminSession} from "@zoeskoul/db";
const h=vi.hoisted(()=>({observe:vi.fn(),seal:vi.fn(),archive:vi.fn(),fence:vi.fn()}));
vi.mock("@zoeskoul/db",()=>({deriveAppDatabaseNames:()=>({database:"fixture_database",migrationRole:"fixture_migration"}),observeDevelopmentRuntimeFence:h.fence}));
vi.mock("./standaloneDevelopmentDataPreservation",()=>({observeExistingDataInTransaction:h.observe,existingDataEvidenceSealMatches:h.seal}));
vi.mock("./standaloneExistingDataRecoveryArchive",()=>({verifyRecoveryArchive:h.archive}));
const scope={ownerId:"owner-1",projectId:"project-1",sourceVersion:2,attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:"a".repeat(64)};
const allocationId="b".repeat(32),verificationAllocationId="c".repeat(32),verificationResourceId="resource-1",fenceBinding="d".repeat(64),seal="e".repeat(64);
const history=[{name:"20260101_init",checksum:"f".repeat(64)}];
const sql='ALTER TABLE "Product" ADD COLUMN "note" TEXT;';
const next={name:"20260102_add",checksum:createHash("sha256").update(sql).digest("hex")};
const binding=createHash("sha256").update(JSON.stringify(["zoebuild-recovery-copy-v1",scope.ownerId,scope.projectId,scope.sourceVersion,scope.attemptId,scope.snapshotSha256,verificationResourceId,verificationAllocationId,allocationId,seal])).digest("hex");
function fixture(){
 const baseline:ExistingDataEvidence={context:scope,clusterSystemId:"123",sourceAllocationId:allocationId,baselineHistory:history,tables:[{name:"Product",columns:[],count:"1",digest:"a".repeat(64)}],sequences:[],seal};
 const query=vi.fn(async(sql:string,_values?:unknown[]):Promise<{rows:Record<string,unknown>[]} >=>({rows:sql.includes("pg_control_system")?[{db:"fixture_database",sid:"123",writable:true,direct:true,admin:true}]:sql.includes("pg_stat_activity")?[{active:"0"}]:[]}));
 const observation:ExistingDataObservation={scope,allocationId,database:"fixture_database",environment:"development",history,evidenceKey:"1".repeat(64),authorize:async()=>true,admin:{fence:{applicationSystemId:"123",platformSystemId:"456",maintenanceDatabase:"postgres"},connect:async<T>(_db:string,run:(s:AdminSession)=>Promise<T>)=>run({query})}};
 h.observe.mockResolvedValue(baseline);
 return {query,baseline,input:{observation,baseline,target:[...history,next],files:[{path:`prisma/migrations/${next.name}/migration.sql`,content:sql}],verificationResourceId,verificationAllocationId,fenceBinding,recovery:{root:"/fixture",masterKey:"2".repeat(64),binding},archive:{version:1 as const,binding,iv:"",tag:"",bytes:"1",sha256:"",seal:""}}};
}
beforeEach(()=>{vi.resetAllMocks();h.seal.mockReturnValue(true);h.archive.mockResolvedValue(undefined);h.fence.mockResolvedValue({state:"suspended",binding:fenceBinding});});
describe("trusted persistent additive SQL transaction (mocked database boundary)",()=>{
 it("verifies archive and original records, applies SQL and history, then checks original records before commit",async()=>{
  const f=fixture();expect(await applyTrustedAdditiveMigration(f.input)).toEqual(f.baseline);
  const sqls=f.query.mock.calls.map(x=>x[0]);expect(sqls).toContain('LOCK TABLE ONLY public."Product" IN ACCESS EXCLUSIVE MODE');expect(sqls).toContain('ALTER TABLE ONLY "public"."Product" ADD COLUMN "note" TEXT;');
  expect(f.query.mock.calls.find(x=>x[0].startsWith('INSERT INTO public._prisma_migrations'))?.[1]?.slice(1)).toEqual([next.checksum,next.name]);
  expect(h.observe.mock.calls.map(c=>c[1].history)).toEqual([history,[...history,next]]);expect(sqls.at(-1)).toBe('COMMIT');expect(h.archive).toHaveBeenCalledOnce();
 });
 it.each(['baseline','after','ddl','ledger'] as const)('rolls back on %s failure',async mode=>{
  const f=fixture();if(mode==='baseline')h.observe.mockRejectedValueOnce(Error('changed'));if(mode==='after')h.observe.mockResolvedValueOnce(f.baseline).mockRejectedValueOnce(Error('changed'));
  if(mode==='ddl'||mode==='ledger'){const original=f.query.getMockImplementation()!;f.query.mockImplementation(async(s,v)=>{if(s.startsWith(mode==='ddl'?'ALTER TABLE':'INSERT INTO'))throw Error('failed');return original(s,v);});}
  await expect(applyTrustedAdditiveMigration(f.input)).rejects.toThrow();const sqls=f.query.mock.calls.map(x=>x[0]);expect(sqls.at(-1)).toBe('ROLLBACK');expect(sqls).not.toContain('COMMIT');if(mode==='baseline')expect(sqls.some(s=>s.startsWith('ALTER TABLE'))).toBe(false);
 });
 it.each(['fence','archive','seal','binding'] as const)('rejects invalid %s before transaction',async mode=>{
  const f=fixture();if(mode==='fence')h.fence.mockResolvedValue({state:'open'});if(mode==='archive')h.archive.mockRejectedValueOnce(Error('missing'));if(mode==='seal')h.seal.mockReturnValue(false);if(mode==='binding')f.input.archive.binding='wrong';
  await expect(applyTrustedAdditiveMigration(f.input)).rejects.toThrow();expect(f.query).not.toHaveBeenCalled();
 });
});
