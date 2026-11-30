/** Explicit local-only additive migration. Never changes an existing migration. */
import {readdirSync} from "node:fs";
import {resolve} from "node:path";
import {spawnSync} from "node:child_process";
import {prisma} from "@zoeskoul/platform-server/prisma";
const args=process.argv.slice(2);
if(args.length>1 || (args.length===1 && !["--video-jobs","--video-failure-codes","--media-quota","--video-import-stage","--media-variants","--media-optimization-attempts","--managed-variant-pins"].includes(args[0]!)))throw Error("REFUSE_UNKNOWN_MIGRATION_ARGUMENT");
const managedVariantPins=args[0]==="--managed-variant-pins";
const mediaOptimization=args[0]==="--media-optimization-attempts"||managedVariantPins;
const mediaVariants=args[0]==="--media-variants"||mediaOptimization;
const videoImportStage=args[0]==="--video-import-stage"||mediaVariants;
const mediaQuota=args[0]==="--media-quota"||videoImportStage;
const videoFailureCodes=args[0]==="--video-failure-codes"||mediaQuota;
const videoJobs=args[0]==="--video-jobs"||videoFailureCodes;
const migration=managedVariantPins?"20261128130000_zoebuild_managed_variant_pins":mediaOptimization?"20261128120000_zoebuild_media_optimization_attempts":mediaVariants?"20261128110000_zoebuild_media_variants":videoImportStage?"20261128100000_zoebuild_video_import_stage":mediaQuota?"20261128090000_zoebuild_media_pilot_quota":videoFailureCodes?"20261128080000_zoebuild_video_failure_codes":videoJobs?"20261128070000_zoebuild_video_job_lifecycle":"20261128060000_zoebuild_media_generation_pilot";
const root=resolve(process.cwd(),"../..");
const fail=(code:string):never=>{throw Error(code);};
function cli(command:string){
  const r=spawnSync("pnpm",["--filter","@zoeskoul/db","exec","prisma","migrate",command],{
    cwd:root,env:process.env,encoding:"utf8",timeout:120000,maxBuffer:1024*1024,
  });
  if(r.error||r.signal)fail("PRISMA_CLI_UNAVAILABLE");
  return {status:r.status,output:(r.stdout??"")+"\n"+(r.stderr??"")};
}
async function identity(){
  const rows=await prisma.$queryRaw<Array<{db:string;addr:string;port:number;schema:string;recovery:boolean}>>`
    SELECT current_database() AS db,host(inet_server_addr()) AS addr,inet_server_port() AS port,
      current_schema() AS schema,pg_is_in_recovery() AS recovery`;
  const row=rows[0];
  if(rows.length!==1||!row||row.db!=="learnoir_db"||row.port!==55432||!["127.0.0.1","::1"].includes(row.addr)||row.schema!=="public"||row.recovery!==false)fail("REFUSE_DATABASE_IDENTITY");
}
function assertCliLocal(output:string){
  if(!/PostgreSQL database "learnoir_db", schema "public" at "(?:localhost|127\.0\.0\.1|\[::1\]):55432"/.test(output))fail("REFUSE_PRISMA_CLI_TARGET");
}
async function main(){
  if(process.env.NODE_ENV==="production"||process.platform!=="darwin")fail("REFUSE_NONLOCAL_ENVIRONMENT");
  const url=new URL(process.env.DATABASE_URL??"");
  if(!["postgresql:","postgres:"].includes(url.protocol)||!["localhost","127.0.0.1","[::1]"].includes(url.hostname)||url.port!=="55432"||url.pathname!=="/learnoir_db"||(url.searchParams.get("schema")??"public")!=="public")fail("REFUSE_DATABASE_URL");
  await identity();console.log("MEDIA_LOCAL_DATABASE_IDENTITY=PASS");
  const disk=readdirSync(resolve(root,"packages/db/prisma/migrations"),{withFileTypes:true}).filter(x=>x.isDirectory()).map(x=>x.name).sort();
  if(!disk.includes(migration))fail("EXPECTED_MIGRATION_MISSING");
  const rows=await prisma.$queryRaw<Array<{migration_name:string;finished_at:Date|null;rolled_back_at:Date|null}>>`
    SELECT migration_name,finished_at,rolled_back_at FROM public._prisma_migrations`;
  if(rows.some(x=>!x.finished_at&&!x.rolled_back_at))fail("REFUSE_UNFINISHED_MIGRATION");
  const applied=new Set(rows.filter(x=>x.finished_at&&!x.rolled_back_at).map(x=>x.migration_name));
  if([...applied].some(name=>!disk.includes(name)))fail("REFUSE_UNKNOWN_APPLIED_MIGRATION");
  const pending=disk.filter(name=>!applied.has(name));
  if(pending.some(name=>name!==migration)||pending.length>1)fail("REFUSE_UNRELATED_PENDING_MIGRATIONS");
  const status=cli("status");assertCliLocal(status.output);
  if(pending.length===1){
    if(status.status!==1||!status.output.includes(migration))fail("REFUSE_CLI_STATUS_MISMATCH");
    const names=[...status.output.matchAll(/\b\d{14}_[a-zA-Z0-9_]+\b/g)].map(x=>x[0]);
    if(names.some(name=>name!==migration))fail("REFUSE_CLI_EXTRA_MIGRATION");
    const deployed=cli("deploy");assertCliLocal(deployed.output);
    if(deployed.status!==0)fail("MEDIA_MIGRATION_DEPLOY_FAILED");
  }else if(status.status!==0)fail("REFUSE_CLI_STATUS_MISMATCH");
  await identity();
  const after=cli("status");assertCliLocal(after.output);
  if(after.status!==0)fail("MEDIA_MIGRATION_STATUS_FAILED");
  const check=await prisma.$queryRaw<Array<{exists:boolean}>>`SELECT to_regclass('public."BuildMediaGenerationJob"') IS NOT NULL AS exists`;
  if(check[0]?.exists!==true)fail("MEDIA_JOB_TABLE_MISSING");
  if(videoJobs){
    const columns=await prisma.$queryRaw<Array<{name:string}>>`
      SELECT column_name AS name FROM information_schema.columns
      WHERE table_schema='public' AND table_name='BuildMediaGenerationJob'`;
    if(!["videoAspectRatio","videoDurationSeconds","nextPollAt","pollLeaseId","pollLeaseUntil","pollAttempts"].every(name=>columns.some(c=>c.name===name)))fail("MEDIA_VIDEO_COLUMNS_MISSING");
    if(videoFailureCodes){
      if(!columns.some(c=>c.name==="failureCode"))fail("MEDIA_VIDEO_FAILURE_CODE_MISSING");
      const constraints=await prisma.$queryRaw<Array<{exists:boolean}>>`SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public."BuildMediaGenerationJob"'::regclass AND conname='BuildMediaGenerationJob_failure_code_check' AND convalidated) AS exists`;
      if(constraints[0]?.exists!==true)fail("MEDIA_VIDEO_FAILURE_CONSTRAINT_MISSING");
      console.log("MEDIA4D4_FAILURE_CODE_MIGRATION=PASS");
      if(mediaQuota){
        const checks=await prisma.$queryRaw<Array<{definition:string}>>`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid='public."BuildMediaGenerationJob"'::regclass AND conname='BuildMediaGenerationJob_pilot_check' AND convalidated`;
        if(checks.length!==1||!checks[0]?.definition.includes('"dailySlot" <= 20')||!checks[0]?.definition.includes('"dailySlot" >= 1'))fail("MEDIA_PILOT_SLOT_CONSTRAINT_MISSING");
        console.log("MEDIA4D4C_QUOTA_MIGRATION=PASS");
        if(videoImportStage){
          if(!["videoImportStage","videoImportAttempts"].every(name=>columns.some(c=>c.name===name)))fail("MEDIA_VIDEO_IMPORT_STAGE_MISSING");
          const stageChecks=await prisma.$queryRaw<Array<{exists:boolean}>>`SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public."BuildMediaGenerationJob"'::regclass AND conname='BuildMediaGenerationJob_import_stage_check' AND convalidated) AS exists`;
          if(stageChecks[0]?.exists!==true)fail("MEDIA_VIDEO_IMPORT_STAGE_CONSTRAINT_MISSING");
          console.log("MEDIA4D6A_IMPORT_STAGE_MIGRATION=PASS");
          if(mediaVariants){
            const variantChecks=await prisma.$queryRaw<Array<{count:number}>>`SELECT count(*)::int AS count FROM pg_constraint WHERE conrelid='public."BuildMediaVariant"'::regclass AND convalidated AND conname IN ('BuildMediaVariant_source_scope_fkey','BuildMediaVariant_identity_check','BuildMediaVariant_metadata_check')`;
            if(variantChecks[0]?.count!==3)fail("MEDIA_VARIANT_CONSTRAINT_MISSING");
            console.log("MEDIA4E1C_VARIANT_CATALOG_MIGRATION=PASS");
            if(mediaOptimization){
              const checks=await prisma.$queryRaw<Array<{count:number}>>`SELECT count(*)::int AS count FROM pg_constraint WHERE conrelid='public."BuildMediaOptimizationAttempt"'::regclass AND convalidated AND conname IN ('BuildMediaOptimizationAttempt_daily_slot_key','BuildMediaOptimizationAttempt_integrity_check')`;
              if(checks[0]?.count!==2)fail("MEDIA_OPTIMIZATION_CONSTRAINT_MISSING");
              console.log("MEDIA4E2C_OPTIMIZATION_ATTEMPTS_MIGRATION=PASS");
              if(managedVariantPins){
                const pins=await prisma.$queryRaw<Array<{name:string;deferred:boolean}>>`SELECT conname AS name, condeferrable AND condeferred AS deferred FROM pg_constraint WHERE conrelid='public."BuildManagedBinaryVariantPin"'::regclass AND convalidated AND conname IN ('BuildManagedBinaryVariantPin_revision_fkey','BuildManagedBinaryVariantPin_variant_fkey','BuildManagedBinaryVariantPin_pkey')`;
                if(pins.length!==3||!pins.some(p=>p.name==="BuildManagedBinaryVariantPin_variant_fkey"&&p.deferred))fail("MANAGED_VARIANT_PIN_CONSTRAINT_MISSING");
                console.log("MEDIA4E2R2_MANAGED_VARIANT_PINS_MIGRATION=PASS");
              }
            }
          }
        }
      }
    }else console.log("MEDIA4B_JOB_MIGRATION=PASS");
  }else console.log("MEDIA_PILOT_MIGRATION=PASS");
}
main().catch(()=>{console.error("MEDIA_PILOT_MIGRATION=REFUSED_OR_FAILED (inspect local Prisma migration status; no reset)");process.exitCode=1;}).finally(()=>prisma.$disconnect());
