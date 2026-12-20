import {createHash} from "node:crypto";
import type {ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";

// Deliberately narrow positive default, not a negative "no database keyword"
// classifier. Other requests remain semantic decisions, including follow-ups.
const SIMPLE_UTILITY=/^(?:please\s+)?(?:create|build|make)\s+(?:a\s+|an\s+)?(?:simple\s+)?(?:to[ -]?do(?:\s+list)?|calculator|stopwatch|timer)(?:\s+(?:app|application))?[.!]?$/i;
const NEUTRAL_CONTEXT=/^(?:hi|hey|hello|what(?:'s| is)? your name|who created you|thank(?:s| you))[?!.]?$/i;
const DATABASE_EVIDENCE=/\b(?:prisma|postgres(?:ql)?|DATABASE_URL|createServerFn|createServerOnlyFn|serverOnly|supabase|drizzle|knex|better-sqlite3|sqlite|mongoose|firebase|indexedDB|fetch|XMLHttpRequest|WebSocket)\b|\bserver\s*:|(?:from\s*|import\s*\()["'][^"']*(?:\/server\/|\/functions\/|\.server|\/api\/)/i;
const DATABASE_PATH=/(?:^|\/)(?:prisma|migrations|schema\.prisma|prisma\.config\.[^/]+)(?:\/|$)/i;
const DATABASE_DEPENDENCY=/(?:^|\/)(?:prisma|adapter-pg|pg|postgres|postgresql|drizzle-orm|knex|sequelize|typeorm|sqlite3|better-sqlite3|mongoose|mongodb|supabase-js|firebase)(?:$|\/)/i;

export function isSimpleFrontendRequest(prompt:string,conversation:readonly unknown[]):boolean {
 if(!SIMPLE_UTILITY.test(prompt.trim()))return false;
 // Do not override a prior implementation requirement. Greetings and identity
 // questions are harmless; anything else stays with semantic classification.
 return conversation.every(turn=>{
  if(!turn||typeof turn!=="object"||!("role" in turn)||!("text" in turn)||typeof turn.text!=="string")return false;
  return turn.role==="assistant"||(turn.role==="user"&&(NEUTRAL_CONTEXT.test(turn.text.trim())||SIMPLE_UTILITY.test(turn.text.trim())));
 });
}

export function hasFrontendOnlyBase(files:readonly {path:string;content:string|null}[]):boolean {
 if(files.some(file=>DATABASE_PATH.test(file.path)||
    (file.path.startsWith("src/")&&file.content!==null&&/\b(?:DATABASE_URL|PrismaClient|postgresql|drizzle-orm|@prisma\/client|@supabase\/supabase-js)\b/i.test(file.content))))return false;
 const manifests=files.filter(file=>file.path==="package.json");
 if(manifests.length!==1||manifests[0]!.content===null)return false;
 try{
  const manifest=JSON.parse(manifests[0]!.content!);
  if(!manifest||typeof manifest!=="object"||Array.isArray(manifest))return false;
  for(const key of ["dependencies","devDependencies","optionalDependencies","peerDependencies"]){
   const dependencies=manifest[key];
   if(dependencies!==undefined&&(!dependencies||typeof dependencies!=="object"||Array.isArray(dependencies)||Object.keys(dependencies).some(name=>DATABASE_DEPENDENCY.test(name)||name.startsWith("@prisma/")||name.startsWith("@supabase/"))))return false;
  }
  return true;
 }catch{return false;}
}

/** Exact completed source, not a draft identification by title or UI state.
 * The store separately validates the retained smoke plan, ordinary source
 * policy, database absence, owner, billing, quiescence and encrypted CAS. */
export function prepareFrontendVerificationRecovery(previous:ZoeAgentCheckpointState,ordinaryPaths:ReadonlySet<string>):ZoeAgentCheckpointState|null {
 if(previous.sourceScope!=="standalone-draft"||previous.phase!=="working"||previous.standaloneFunctionalTesting!==false||
    !Number.isSafeInteger(previous.nextStep)||previous.nextStep<1||previous.nextStep>4096||!previous.stagedEdits.length||
    previous.pendingImage||previous.verifiedCandidate||previous.functionalVerification||previous.browserChecks||previous.browserPlanCorrections||
    previous.shopifyDiscoveryBinding||previous.shopifyApproval||previous.shopifyMediaApproval||previous.databaseSchemaBinding||
    previous.mediaReuse||previous.mediaGeneration||previous.mediaOptimization||previous.optionalImageGeneration||
    previous.verificationPurpose||previous.verificationPause||previous.verificationInterruption||
    previous.standaloneDependencyPreparation?.commerceRequired||
    previous.observations.some(o=>/^(?:media[-_]|shopify_|database[-_]|existing-media-|standalone-(?!draft-prepared$))/.test(o.action)))return null;
 const last=previous.observations.at(-1);
 const completion=last?.response as {state?:unknown;summary?:unknown;stagedFileCount?:unknown}|undefined;
 const digest=createHash("sha256").update(JSON.stringify([...previous.stagedEdits].sort((a,b)=>a.path.localeCompare(b.path)))).digest("hex");
 if(last?.action!=="standalone-draft-prepared"||last.arguments.draftSha256!==digest||
    completion?.state!=="unverified-draft"||typeof completion.summary!=="string"||!completion.summary.trim()||
    completion.stagedFileCount!==previous.stagedEdits.length||
    (previous.standaloneDependencyPreparation&&previous.standaloneDependencyPreparation.draftSha256!==digest))return null;
 // Recovery never removes staged files or silently changes a manifest. Only
 // presentation files and positive browser persistence evidence are admitted.
 if(previous.stagedEdits.some(edit=>!/^src\/(?:styles\.css|(?:routes|components|layouts|hooks|data|lib|utils|context|providers|styles)\/[A-Za-z0-9_./-]+\.(?:tsx|ts|jsx|css|json))$/.test(edit.path)||
    DATABASE_PATH.test(edit.path)||DATABASE_EVIDENCE.test(edit.content)||(!edit.create&&!ordinaryPaths.has(edit.path)))||
    !previous.stagedEdits.some(edit=>/\blocalStorage\s*\.\s*(?:getItem|setItem)\s*\(/.test(edit.content)))return null;
 // Ordinary inspection cannot reopen protected standalone-only paths (e.g.
 // package.json). Keep every admitted interval and record omitted path names.
 const excludedInspectionPaths=previous.inspected.filter(([path])=>!ordinaryPaths.has(path)).map(([path])=>path);
 const {sourceScope,standaloneFunctionalTesting,standaloneDependencyPreparation,standaloneCompilerContextUserBytes,...rest}=previous;
 return {...rest,phase:"verification-pending",proposalSummary:completion.summary,
  fullyReadPaths:previous.fullyReadPaths.filter(path=>ordinaryPaths.has(path)),
  inspected:previous.inspected.filter(([path])=>ordinaryPaths.has(path)),
  observations:[...previous.observations,{action:"frontend-verification-recovered",arguments:{draftSha256:digest},
   response:{previousScope:"standalone-draft",excludedInspectionPaths,previousPreparationSnapshot:standaloneDependencyPreparation?.snapshotSha256??null}}]};
}
