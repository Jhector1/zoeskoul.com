import {it,expect} from "vitest";
import {createHash} from "node:crypto";
import {readNativeStorageReconciliationSnapshot} from "@zoeskoul/platform-server/billing/platformResourceLedger";
import {inspectNativeStorageReconciliation,inspectNativeSupplementalStorage} from "@zoeskoul/platform-server/billing/nativeStorageReconciliation";
import {createZoeBuildMediaInventoryReader,createZoeBuildThumbnailInventoryReader,createZoeBuildPublishInventoryReader} from "./cloudflareR2MediaServer";
const fingerprint=(value:unknown)=>createHash("sha256").update(JSON.stringify(value,(_k,v)=>typeof v==="bigint"?v.toString():v)).digest("hex");
it.runIf(process.env.NATIVE_STORAGE_RECONCILIATION_ACCEPTANCE==="LOCAL_READ_ONLY")("reconciles the designated local test owner without changing quota or R2",async()=>{
  const url=new URL(process.env.DATABASE_URL??"");
  if(process.env.NODE_ENV!=="development" || !["postgresql:","postgres:"].includes(url.protocol)||!["localhost","127.0.0.1","[::1]"].includes(url.hostname)||url.port!=="55432"||url.pathname!=="/learnoir_db"||(url.searchParams.get("schema")??"public")!=="public"||url.searchParams.has("options"))throw Error("LOCAL_DATABASE_REQUIRED");
  const owner=process.env.ZOEBUILD_V1_FREE_TEST_USER_ID;
  if(!owner||process.env.ZOEBUILD_V1_TEST_FREE_CHAT!=="1")throw Error("DESIGNATED_LOCAL_OWNER_REQUIRED");
  const {getPrismaClient}=await import("@zoeskoul/db");const db=getPrismaClient();
  try {
    const [identity]=await db.$queryRaw<Array<{ok:boolean}>>`SELECT current_database()='learnoir_db' AND current_schema()='public' AND inet_server_port()=55432 AND host(inet_server_addr()) IN ('127.0.0.1','::1') AND NOT pg_is_in_recovery() AS ok`;
    expect(identity?.ok).toBe(true);
    expect(await db.user.count({where:{id:owner}})).toBe(1);
    const before=await readNativeStorageReconciliationSnapshot(db,owner);
    const reader=before.records.length?createZoeBuildMediaInventoryReader(owner):null;
    const report=await inspectNativeStorageReconciliation({ownerId:owner,snapshot:before,stat:key=>{if(!reader)throw Error("UNEXPECTED_REMOTE_RECORD");return reader.stat(key);}});
    // Lazy initialization: no unrelated secret required when there are no
    // candidates. Configuration errors become redacted reconciliation issues.
    let publish:ReturnType<typeof createZoeBuildPublishInventoryReader>|undefined;
    let thumbnails:ReturnType<typeof createZoeBuildThumbnailInventoryReader>|undefined;
    const supplemental=await inspectNativeSupplementalStorage({ownerId:owner,snapshot:before,mediaReport:report,
      publishStat:key=>(publish??=createZoeBuildPublishInventoryReader(owner)).stat(key),
      thumbnailStat:key=>(thumbnails??=createZoeBuildThumbnailInventoryReader()).stat(key)});
    const after=await readNativeStorageReconciliationSnapshot(db,owner);
    expect(fingerprint(after)).toBe(fingerprint(before));
    console.log("NATIVE_STORAGE_RECONCILIATION="+JSON.stringify(report));
    console.log("NATIVE_STORAGE_KNOWN_REMOTE_COVERAGE="+JSON.stringify(supplemental));
    console.log("NATIVE_STORAGE_READ_ONLY_ACCEPTANCE=PASS QUOTA_ACTIVATION=NO R2_WRITES=0");
  }finally{await db.$disconnect();}
},120_000);
