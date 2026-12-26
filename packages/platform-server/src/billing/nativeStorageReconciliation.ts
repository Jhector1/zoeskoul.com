import {createHash} from "node:crypto";
import {publicationOperationKey,METERED_MEDIA_ORIGINAL_MAX_BYTES,meteredMediaOriginalOperationKey,METERED_MEDIA_VARIANT_MAX_BYTES,meteredMediaVariantOperation,type readNativeStorageReconciliationSnapshot} from "./platformResourceLedger";

type Snapshot = Awaited<ReturnType<typeof readNativeStorageReconciliationSnapshot>>;
type Stat = (key: string,verifyDigest?:boolean) => Promise<bigint | null>;
const unsigned = (value: string) => {
  if (!/^(0|[1-9][0-9]*)$/.test(value)) throw Error("NATIVE_STORAGE_INVALID_QUANTITY");
  return BigInt(value);
};

/** A read-only proposal for reconciliation. Never use this result to admit
 * writes or release reservations. No claim about orphan or publish bytes. */
type RecordedSnapshot=Pick<Snapshot,"capacity"|"inventory"|"records"|"reservations"|"mediaJobs"|"mediaVariants">;
export type RecordedIntent=Snapshot["records"][number];
type VerifiedIntent=(row:RecordedIntent)=>Promise<void>;
export async function inspectNativeStorageReconciliation(input: {ownerId:string;snapshot:Snapshot;stat:Stat;verifiedIntent?:VerifiedIntent}) {
  return reconcileRecordedStorage(input);
}

/** The same owner/object/hold matching rules, without any remote requests.
 * This is a conservative recorded-byte admission floor, not a complete R2
 * inventory or permission to release a reservation. */
export async function recordedNativeStorageAdmissionFloor(input:{ownerId:string;snapshot:RecordedSnapshot}) {
  const result=await reconcileRecordedStorage(input);
  return {used:BigInt(result.conservativeUsedBytes),reserved:BigInt(result.conservativeReservedBytes)};
}
async function reconcileRecordedStorage(input: {ownerId:string;snapshot:RecordedSnapshot;stat?:Stat;verifiedIntent?:VerifiedIntent}) {
  const {ownerId,snapshot,stat}=input;
  if (!/^[A-Za-z0-9_-]{4,128}$/.test(ownerId)) throw Error("NATIVE_STORAGE_OWNER_INVALID");
  const groups = new Map<string, Snapshot["records"]>();
  const reservations = new Map(snapshot.reservations.map(r=>[r.operationKey,r]));
  if (reservations.size !== snapshot.reservations.length) throw Error("NATIVE_STORAGE_DUPLICATE_RESERVATION");
  const issues = new Map<string,number>();
  function issue(code:string) {issues.set(code,(issues.get(code)??0)+1);}
  // Native data is already included in the DB inventory; include it in ledger
  // reconciliation only, not in verified remote bytes or the candidate a second time.
  let expectedUsed=0n, expectedReserved=0n, verifiedUsed=0n, verifiedPending=0n, observedRemote=0n, galleryOnly=0n, retainedFloor=0n;
  const matchedReserved = new Set<string>();
  for(const r of reservations.values()){
    if(!/^publication:[0-9a-f]{64}$/.test(r.operationKey))continue;
    if(r.state==="reserved")matchedReserved.add(r.operationKey);
    if(r.state==="settled"&&r.settledUnits===r.maximumUnits){expectedUsed+=r.maximumUnits;retainedFloor+=r.maximumUnits;}
  }
  // A credit-funded original is bound to the globally unique job and exact
  // asset path; a hold before catalog import remains reserved without an object.
  const originals=new Map<string,{job:Snapshot["mediaJobs"][number];operationKey:string}>();
  const observedOriginals=new Set<string>();
  for(const job of snapshot.mediaJobs??[]){
    const operationKey=meteredMediaOriginalOperationKey(job.id);
    if(!/^[A-Za-z0-9_-]{4,128}$/.test(job.buildId)||job.assetId!==`asset_${job.id.replaceAll("-","")}`||
      !["image","video"].includes(job.kind))throw Error("NATIVE_STORAGE_MEDIA_JOB_SCOPE_INVALID");
    if(originals.has(job.assetId))throw Error("NATIVE_STORAGE_DUPLICATE_MEDIA_JOB");
    originals.set(job.assetId,{job,operationKey});
    const r=reservations.get(operationKey);
    if(!r||r.maximumUnits!==METERED_MEDIA_ORIGINAL_MAX_BYTES){issue("MEDIA_ORIGINAL_HOLD_MISSING_OR_INVALID");continue;}
    if(job.state!=="completed"&&r.state==="reserved"&&r.settledUnits===0n)matchedReserved.add(operationKey);
    else if(job.state!=="completed"||r.state!=="settled"||r.settledUnits<=0n)issue("MEDIA_ORIGINAL_HOLD_STATE_MISMATCH");
  }

  const variantHolds=new Map<string,{operationKey:string;state:string}>();
  const observedVariants=new Set<string>();
  for(const attempt of snapshot.mediaVariants??[]){
    const {operationKey}=meteredMediaVariantOperation({ownerId,identity:attempt.identity});
    if(attempt.identity.split("/")[2]!==attempt.buildId)throw Error("NATIVE_STORAGE_VARIANT_SCOPE_INVALID");
    const hold=reservations.get(operationKey);
    if(!hold)continue; // Historical operator imports had no resource hold.
    if(variantHolds.has(attempt.identity))throw Error("NATIVE_STORAGE_DUPLICATE_VARIANT_ATTEMPT");
    variantHolds.set(attempt.identity,{operationKey,state:attempt.state});
    if(hold.maximumUnits!==METERED_MEDIA_VARIANT_MAX_BYTES)issue("MEDIA_VARIANT_HOLD_INVALID");
    else if(["reserved","uncertain"].includes(attempt.state)&&hold.state==="reserved"&&hold.settledUnits===0n)matchedReserved.add(operationKey);
    else if(attempt.state!=="ready"||hold.state!=="settled"||hold.settledUnits<=0n)issue("MEDIA_VARIANT_HOLD_STATE_MISMATCH");
  }

  for (const row of snapshot.records) {
    const parts=row.objectKey.split("/");
    if (!/^[A-Za-z0-9_-]{4,128}$/.test(row.buildId) || parts[1]!==ownerId || parts[2]!==row.buildId ||
        !["project-media","project-media-variants"].includes(parts[0]) || parts.at(-1)!==row.sha256 ||
        !/^[0-9a-f]{64}$/.test(row.sha256) || typeof row.bytes!=="bigint" || row.bytes<=0n)
      throw Error("NATIVE_STORAGE_OBJECT_SCOPE_INVALID");
    const prior=groups.get(row.objectKey)??[];prior.push(row);groups.set(row.objectKey,prior);
  }
  for (const reservation of snapshot.reservations) {
    if (reservation.maximumUnits<=0n || reservation.settledUnits<0n || reservation.settledUnits>reservation.maximumUnits)
      throw Error("NATIVE_STORAGE_INVALID_RESERVATION");
    if (reservation.state==="reserved") expectedReserved+=reservation.maximumUnits;
  }
  for (const [key,rows] of groups) {
    const first=rows[0];
    if (rows.some(r=>r.bytes!==first.bytes||r.sha256!==first.sha256||r.buildId!==first.buildId)) throw Error("NATIVE_STORAGE_OBJECT_IDENTITY_CONFLICT");
    const intents=rows.filter(r=>r.kind==="intent");
    if (intents.length>1) throw Error("NATIVE_STORAGE_DUPLICATE_INTENT");
    const intent=intents[0];
    const parts=key.split("/");
    const original=parts[0]==="project-media"&&parts.length===5&&rows.some(r=>r.kind==="gallery")?originals.get(parts[3]!):undefined;
    let originalHeld=false;
    const uploadKey=parts[0]==="project-media"&&parts.length===5&&parts[1]===ownerId&&parts[2]===first.buildId&&/^asset_[a-f0-9]{32}$/.test(parts[3]!)&&rows.some(r=>r.kind==="gallery")&&!original?`media-upload:${parts[3]}`:null;
    const uploadHold=uploadKey?reservations.get(uploadKey):undefined;
    if(uploadHold){
      if(intent||rows.length!==1||uploadHold.maximumUnits!==first.bytes)issue("MEDIA_UPLOAD_SETTLEMENT_MISMATCH");
      else if(uploadHold.state==="settled"&&uploadHold.settledUnits===first.bytes)expectedUsed+=first.bytes;
      else if(uploadHold.state==="reserved"&&uploadHold.settledUnits===0n){originalHeld=true;matchedReserved.add(uploadKey!);}
      else issue("MEDIA_UPLOAD_SETTLEMENT_MISMATCH");
    }
    if(original){
      if(original.job.buildId!==first.buildId || !first.mime.startsWith(original.job.kind+"/"))throw Error("NATIVE_STORAGE_MEDIA_JOB_SCOPE_INVALID");
      observedOriginals.add(original.job.assetId);
      const hold=reservations.get(original.operationKey);
      if(hold?.maximumUnits===METERED_MEDIA_ORIGINAL_MAX_BYTES){
        if(original.job.state==="completed"&&hold.state==="settled"&&hold.settledUnits===first.bytes&&first.bytes<=hold.maximumUnits){
          expectedUsed+=first.bytes;
        }else if(original.job.state!=="completed"&&hold.state==="reserved"&&hold.settledUnits===0n&&first.bytes<=hold.maximumUnits){
          originalHeld=true;
        }else issue("MEDIA_ORIGINAL_SETTLEMENT_MISMATCH");
      }
      if(intent)issue("MEDIA_ORIGINAL_NATIVE_INTENT_OVERLAP");
    }
    const variantIdentity=parts[0]==="project-media-variants"&&parts.length===7&&rows.some(r=>r.kind==="variant")?parts.slice(0,-1).join("/"):null;
    const variant=variantIdentity?variantHolds.get(variantIdentity):undefined;
    let variantHeld=false;
    if(variant&&variantIdentity){
      observedVariants.add(variantIdentity);
      const hold=reservations.get(variant.operationKey)!;
      if(hold.maximumUnits===METERED_MEDIA_VARIANT_MAX_BYTES){
        if(variant.state==="ready"&&hold.state==="settled"&&hold.settledUnits===first.bytes&&first.bytes<=hold.maximumUnits)expectedUsed+=first.bytes;
        else if(["reserved","uncertain"].includes(variant.state)&&hold.state==="reserved"&&hold.settledUnits===0n&&first.bytes<=hold.maximumUnits)variantHeld=true;
        else issue("MEDIA_VARIANT_SETTLEMENT_MISMATCH");
      }
      if(intent)issue("MEDIA_VARIANT_NATIVE_INTENT_OVERLAP");
    }
    const pending=intent?.state==="pending";
    const r=intent?.intentId?reservations.get(intent.intentId):undefined;
    const held=pending&&r?.state==="reserved"&&r.maximumUnits===first.bytes&&r.settledUnits===0n;
    if (pending) {
      if (held && intent.intentId) matchedReserved.add(intent.intentId);
      else issue("PENDING_INTENT_WITHOUT_MATCHING_RESERVATION");
      if (rows.length>1) issue("PENDING_OBJECT_HAS_RETAINED_REFERENCE");
    } else if (intent) {
      if (!["uploaded","committed"].includes(intent.state??"")) issue("UNKNOWN_INTENT_STATE");
      expectedUsed+=first.bytes;
      // Legacy bootstrap can include old intents with no reservation. Flag
      // rather than silently changing or recharging their usage.
      if (!r) issue("INTENT_WITHOUT_RESERVATION");
      else if (r.state!=="settled"||r.settledUnits!==first.bytes) issue("INTENT_SETTLEMENT_MISMATCH");
    }
    // Missing or unavailable remote metadata cannot free recorded storage.
    // Only a sole pending intent with its exact live reservation is excluded
    // from this floor; its entire maximum is already counted as reserved.
    const coveredByReservation=Boolean((held||originalHeld||variantHeld) && rows.length===1);
    if(!coveredByReservation)retainedFloor+=first.bytes;
    if (!stat) continue; // Admission uses only recorded bytes and exact holds.
    // Confirmed immutable intents use their exact settlement on the
    // recurring sweep. Explicit diagnostic readers still probe every key.
    if(input.verifiedIntent&&rows.length===1){
      const receipt=r??uploadHold??(original?reservations.get(original.operationKey):
        variant?reservations.get(variant.operationKey):undefined);
      if(pending||receipt?.state==="settled"&&receipt.settledUnits===first.bytes&&
        (original?original.job.state==="completed"&&receipt.maximumUnits===METERED_MEDIA_ORIGINAL_MAX_BYTES:
         variant?variant.state==="ready"&&receipt.maximumUnits===METERED_MEDIA_VARIANT_MAX_BYTES:
         receipt.maximumUnits===first.bytes))continue;
    }
    // Sequential bounded reads, outside ledger transactions.
    const recover=!!input.verifiedIntent&&intent&&rows.length===1&&!pending&&
       (intent.state==="uploaded"||intent.state==="committed")&&
       (!r||r.state==="reserved"&&r.maximumUnits===first.bytes&&r.settledUnits===0n);
    let actual:bigint|null;
    try {actual=recover?await stat(key,true):await stat(key);} catch {issue("REMOTE_METADATA_UNAVAILABLE");continue;}
    if (actual===null) {if ((!pending&&!originalHeld&&!variantHeld)||rows.length>1) issue("RETAINED_OBJECT_MISSING");continue;}
    if(typeof actual!=="bigint"||actual<0n){issue("REMOTE_LENGTH_INVALID");continue;}
    if(actual>first.bytes)retainedFloor+=actual-first.bytes;
    if (actual!==first.bytes) {issue("REMOTE_LENGTH_MISMATCH");continue;}
    if(recover&&input.verifiedIntent&&intent){
      try{await input.verifiedIntent(intent);}catch{issue("INTENT_RECONCILIATION_UNCONFIRMED");}
    }
    observedRemote+=actual;
    if ((held||originalHeld||variantHeld) && rows.length===1) verifiedPending+=actual;
    else if (pending||originalHeld||variantHeld) issue("AMBIGUOUS_PENDING_OBJECT");
    else {verifiedUsed+=actual;if (!intent)galleryOnly+=actual;}
  }
  for(const {job} of originals.values())if(job.state==="completed"&&!observedOriginals.has(job.assetId))issue("MEDIA_ORIGINAL_COMPLETED_ASSET_MISSING");
  for(const [identity,attempt] of variantHolds)if(attempt.state==="ready"&&!observedVariants.has(identity))issue("MEDIA_VARIANT_READY_ASSET_MISSING");
  for (const r of snapshot.reservations) if(r.state==="reserved"&&!matchedReserved.has(r.operationKey)) issue("UNMATCHED_RESERVATION");
  const used=unsigned(snapshot.capacity.used),reserved=unsigned(snapshot.capacity.reserved),limit=unsigned(snapshot.capacity.limit);
  if (expectedUsed!==used) issue("EXISTING_USED_LEDGER_MISMATCH");
  if (expectedReserved!==reserved) issue("EXISTING_RESERVED_LEDGER_MISMATCH");
  const db=unsigned(snapshot.inventory.retainedDatabaseBytes);
  const candidateUsed=db+verifiedUsed;
  const candidateCommitted=candidateUsed+reserved;
  // Preserve excess legacy ledger usage rather than treating drift as free
  // capacity. A mismatched reservation snapshot uses the greater quantity.
  const unexplainedUsed=used>expectedUsed?used-expectedUsed:0n;
  const conservativeUsed=db+retainedFloor+unexplainedUsed;
  const conservativeReserved=reserved>expectedReserved?reserved:expectedReserved;
  const conservativeCommitted=conservativeUsed+conservativeReserved;
  return {accounting:"read_only_partial_reconciliation" as const,objectCount:groups.size,
    issues:Object.fromEntries([...issues].sort(([a],[b])=>a.localeCompare(b))),
    recordedDatabaseBytes:db.toString(),verifiedRecordedRemoteBytes:observedRemote.toString(),
    verifiedPendingBytes:verifiedPending.toString(),verifiedGalleryOnlyBytes:galleryOnly.toString(),
    existingUsedBytes:used.toString(),existingReservedBytes:reserved.toString(),
    expectedIntentUsedBytes:expectedUsed.toString(),expectedLedgerUsedBytes:expectedUsed.toString(),
    candidateUsedBytes:candidateUsed.toString(),candidateCommittedBytes:candidateCommitted.toString(),
    candidateAvailableBytes:(limit>candidateCommitted?limit-candidateCommitted:0n).toString(),
    conservativeUsedBytes:conservativeUsed.toString(),
    conservativeReservedBytes:conservativeReserved.toString(),
    conservativeCommittedBytes:conservativeCommitted.toString(),
    conservativeKnownAvailableBytes:(limit>conservativeCommitted?limit-conservativeCommitted:0n).toString(),
    limitBytes:limit.toString(),
    // This report covers only the recorded media namespaces and measured DB
    // payloads. Publishing, thumbnails and unknown/orphan keys are not proven.
    quotaActivationAuthorized:false};
}

/** Supplemental, read-only coverage for known publication and thumbnail keys.
 * No orphan listing, no content integrity proof, no write authorization.
 * All key scopes are checked before any HEAD. The same object can appear in
 * the artifact catalog and several publication operations; count it once. */
export async function inspectNativeSupplementalStorage(input: {
  ownerId:string;
  snapshot:Pick<Snapshot,"publishedBundles"|"thumbnailVersions">&Partial<Pick<Snapshot,"reservations">>;
  publishStat:Stat;
  thumbnailStat:Stat;
  mediaReport:Awaited<ReturnType<typeof inspectNativeStorageReconciliation>>;
}) {
  const {ownerId,snapshot,mediaReport}=input;
  const id=/^[A-Za-z0-9_-]{4,128}$/;
  const validVersion=(v:number)=>Number.isSafeInteger(v)&&v>0;
  const published=publishedBundleKeys(ownerId,snapshot.publishedBundles);
  const thumbnails=new Set<string>();
  const ownerDigest=createHash("sha256").update(ownerId).digest("hex");
  for(const row of snapshot.thumbnailVersions){
    if(!id.test(row.buildId)||!validVersion(row.sourceVersion))throw Error("NATIVE_STORAGE_THUMBNAIL_SCOPE_INVALID");
    thumbnails.add(`project-thumbnails/${ownerDigest}/${row.buildId}/${row.sourceVersion}/homepage-v1`);
  }
  const issues=new Map<string,number>(Object.entries(mediaReport.issues));
  const issue=(code:string)=>issues.set(code,(issues.get(code)??0)+1);
  let publishedBytes=0n,thumbnailBytes=0n,publishedPresent=0,thumbnailPresent=0;
  async function stat(key:string,read:Stat,kind:"PUBLISH"|"THUMBNAIL",required:boolean){
    try {
      const value=await read(key);
      if(value===null){if(required)issue(kind+"_OBJECT_MISSING");return null;}
      if(typeof value!=="bigint"||value<=0n){issue(kind+"_LENGTH_INVALID");return null;}
      return value;
    }catch{issue(kind+"_METADATA_UNAVAILABLE");return null;}
  }
  const holds=new Map(snapshot.reservations?.map(r=>[r.operationKey,r]));
  let alreadyCounted=0n,pending=0n;
  for(const [key,required] of published){
    const bytes=await stat(key,input.publishStat,"PUBLISH",required);
    if(bytes===null)continue;
    publishedBytes+=bytes;publishedPresent++;
    const hold=holds.get(publicationOperationKey(key));
    if(hold?.maximumUnits===bytes){
      if(hold.state==="settled"&&hold.settledUnits===bytes)alreadyCounted+=bytes;
      if(hold.state==="reserved"){pending+=bytes;alreadyCounted+=bytes;}
    }
  }
  for(const key of thumbnails){const bytes=await stat(key,input.thumbnailStat,"THUMBNAIL",false);if(bytes!==null){thumbnailBytes+=bytes;thumbnailPresent++;}}
  const candidateUsed=unsigned(mediaReport.candidateUsedBytes)+publishedBytes-pending+thumbnailBytes;
  const candidateCommitted=candidateUsed+unsigned(mediaReport.existingReservedBytes);
  const limit=unsigned(mediaReport.limitBytes);
  const conservativeUsed=unsigned(mediaReport.conservativeUsedBytes)+publishedBytes-alreadyCounted+thumbnailBytes;
  const conservativeReserved=unsigned(mediaReport.conservativeReservedBytes);
  const conservativeCommitted=conservativeUsed+conservativeReserved;
  return {accounting:"read_only_known_retained_objects" as const,
    issues:Object.fromEntries([...issues].sort(([a],[b])=>a.localeCompare(b))),
    publishedBundleCandidates:published.size,publishedBundleObjects:publishedPresent,publishedBundleBytes:publishedBytes.toString(),
    thumbnailCandidates:thumbnails.size,thumbnailObjects:thumbnailPresent,thumbnailBytes:thumbnailBytes.toString(),
    candidateUsedBytes:candidateUsed.toString(),candidateCommittedBytes:candidateCommitted.toString(),
    candidateAvailableBytes:(limit>candidateCommitted?limit-candidateCommitted:0n).toString(),
    conservativeUsedBytes:conservativeUsed.toString(),
    conservativeReservedBytes:conservativeReserved.toString(),
    conservativeCommittedBytes:conservativeCommitted.toString(),
    conservativeKnownAvailableBytes:(limit>conservativeCommitted?limit-conservativeCommitted:0n).toString(),
    // Unknown orphan objects and required bundles with missing HEAD metadata
    // have no proved size. Even a clean known-object scan is not admission.
    limitBytes:limit.toString(),quotaActivationAuthorized:false};
}


export function publishedBundleKeys(ownerId:string,rows:Snapshot["publishedBundles"]){
  const id=/^[A-Za-z0-9_-]{4,128}$/;
  const hex=/^[0-9a-f]{64}$/;
  const validVersion=(v:number)=>Number.isSafeInteger(v)&&v>0;
  if(!id.test(ownerId))throw Error("NATIVE_STORAGE_OWNER_INVALID");
  const published=new Map<string,boolean>();
  for(const row of rows){
    const parts=row.objectKey.split("/");
    if(!id.test(row.buildId)||!validVersion(row.sourceVersion)||!hex.test(row.artifactHash)||
      typeof row.required!=="boolean"||parts.length!==6||parts[0]!=="published-artifacts"||parts[1]!==ownerId||
      parts[2]!==row.buildId||parts[3]!==String(row.sourceVersion)||parts[4]!==row.artifactHash||!hex.test(parts[5]))
      throw Error("NATIVE_STORAGE_PUBLISH_SCOPE_INVALID");
    published.set(row.objectKey,(published.get(row.objectKey)??false)||row.required);
  }
  return published;
}
