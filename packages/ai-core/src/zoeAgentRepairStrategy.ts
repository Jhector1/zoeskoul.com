import {zoeSourceSha256} from "./zoeExactSourcePatch";

type Observation=Readonly<{action:string;arguments:Record<string,unknown>;response:unknown}>;
type Draft=Readonly<{path:string;content:string;create:boolean}>;
type PatchRecoveryPage=Readonly<{path:string;sha256:string;offset:number;totalCharacters:number;content:string;nextOffset:number|null;source:"staged"}>;
type PatchRecovery=Readonly<{error:string;path:string;sha256:string;matchingOffsets:readonly number[];moreMatches:boolean;sourcePage?:PatchRecoveryPage;instruction:string}>;
const record=(value:unknown):Record<string,unknown>|undefined=>value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:undefined;
const inspectionActions=new Set(["read","read_staged","read_many","inspect","list","search"]);
const verificationInstructions:Readonly<Record<string,string>>={
  "candidate-syntax-rejected":"Correct the current local syntax or resolved-import diagnostic before any build. Fix the first parser error before addressing its cascading diagnostics.",
  "standalone-compiler-preflight-rejected":"Correct the reported compiler error using exact source and the declared or installed API evidence. Do not add casts, suppress diagnostics, or change dependencies merely to hide an error.",
  "candidate-build-rejected":"Correct the reported compiler location using the actual source and API contracts. Verify the changed candidate rather than repeating the identical build.",
  "candidate-build-investigation":"Investigate the reported build tool, imports, exports, dependency and asset references. If there is no source location, inspect the relevant entry and its immediate imports; do not invent compiler output.",
  "candidate-runtime-rejected":"Trace the failing server route through its loader and server functions. Use observed runtime evidence and current source; preserve authentication and database boundaries.",
  "candidate-browser-rejected":"Distinguish client exceptions and SSR/hydration issues using the actual browser evidence. Inspect the involved route and its imports; do not suppress errors or remove requested features.",
  "candidate-source-investigation":"Investigate the observed document, required HTTP health contract or external-resource problem using the current source. Correct only a supported cause; do not guess a URL or stack trace.",
  "candidate-functional-rejected":"Trace the failed frozen browser step through its UI, server action and persistence. Preserve the original test expectations and only use authorized plan corrections.",
  "standalone-browser-rejected":"Trace the failed browser step through UI, session, server action and persistence. Preserve every original action, assertion and independent database readback; only use authorized readiness corrections.",
};
/** Similar compiler diagnostics across changed candidates are evidence to
 * reconsider the repair method, not proof of an identical root cause. Ignore
 * coordinates for this advisory comparison: inserting lines can move an error.
 * Never convert unknown/unscoped failures into source repair. */
function compilerDiagnosticSignature(o:Observation,drafts:ReadonlyMap<string,Draft>):string|null{
  if(o.action!=="standalone-compiler-preflight-rejected"&&o.action!=="candidate-build-rejected")return null;
  const diagnostics=record(o.response)?.diagnostics;
  if(!Array.isArray(diagnostics)||!diagnostics.length||diagnostics.length>16)return null;
  const keys:string[]=[];
  for(const value of diagnostics){
    const d=record(value);
    if(!d||typeof d.path!=="string"||!drafts.has(d.path)||typeof d.code!=="string"||!(/^(?:TS\d{4,5}|UNRESOLVED_IMPORT|MISSING_EXPORT|SYNTAX_ERROR|ASSET_RESOLUTION)$/.test(d.code)))return null;
    if(d.subject!==undefined&&d.subject!==null&&(typeof d.subject!=="string"||! /^[A-Za-z0-9_@./#$-]{1,160}$/.test(d.subject)))return null;
    if(!(typeof d.line==="number"&&Number.isSafeInteger(d.line)&&d.line>=1)&&typeof d.subject!=="string")return null;
    keys.push(JSON.stringify([d.path,d.code,d.subject??null]));
  }
  return JSON.stringify(keys.sort());
}
function repeatedCompilerRejection(current:Observation|undefined,observations:readonly Observation[],drafts:ReadonlyMap<string,Draft>):boolean{
  if(!current||typeof current.arguments.draftSha256!=="string"||! /^[a-f0-9]{64}$/.test(current.arguments.draftSha256))return false;
  const signature=compilerDiagnosticSignature(current,drafts);
  if(!signature)return false;
  // A successful or different verification outcome ends the comparison. A
  // prepared candidate or ordinary inspection is not a verification outcome.
  for(let i=observations.lastIndexOf(current)-1;i>=0;i--){
    const prior=observations[i]!;
    if(prior.action===current.action){
      const digest=prior.arguments.draftSha256;
      return typeof digest==="string"&&/^[a-f0-9]{64}$/.test(digest)&&digest!==current.arguments.draftSha256&&compilerDiagnosticSignature(prior,drafts)===signature;
    }
    if(/^(?:candidate-|standalone-).*?(?:passed|rejected|investigation)$/.test(prior.action))return false;
  }
  return false;
}
function syntaxDiagnosticSignature(diagnostics:readonly unknown[]):string|null{
  if(!diagnostics.length||diagnostics.length>16)return null;
  const keys:string[]=[];
  for(const value of diagnostics){
    const d=record(value);
    if(!d||typeof d.path!=="string"||typeof d.code!=="string"||
      !/^(?:TS\d{4,5}|LOCAL_IMPORT_PATH|ROOT_RELATIVE_NAVIGATION|SOURCE_PATH_OR_SHAPE_DENIED)$/.test(d.code))return null;
    keys.push(JSON.stringify([d.path,d.code,typeof d.excerpt==="string"?d.excerpt.slice(0,240):null]));
  }
  return JSON.stringify(keys.sort());
}
function repeatedSyntaxRejection(observations:readonly Observation[],draftSha256:string,diagnostics:readonly unknown[]):boolean{
  const signature=syntaxDiagnosticSignature(diagnostics);
  if(!signature)return false;
  // Only a changed candidate with the same current syntax pattern proves the
  // previous repair method failed. Unchanged retries are handled by the loop.
  for(let i=observations.length-1;i>=0;i--){
    const prior=observations[i]!;
    if(prior.action==="candidate-syntax-rejected"&&typeof prior.arguments.draftSha256==="string"&&/^[a-f0-9]{64}$/.test(prior.arguments.draftSha256)&&prior.arguments.draftSha256!==draftSha256){
      const preserved=record(prior.response)?.diagnostics;
      if(Array.isArray(preserved)&&syntaxDiagnosticSignature(preserved)===signature)return true;
    }
    if(/^(?:candidate-|standalone-).*?(?:passed)$/.test(prior.action))return false;
  }
  return false;
}
const patchErrors=new Set(["PATCH_ANCHOR_MISSING","PATCH_ANCHOR_AMBIGUOUS","PATCH_SOURCE_STALE","PATCH_RANGE_MISMATCH","PATCH_RANGE_OVERLAP","PATCH_SELECTOR_MIXED","PATCH_SELECTOR_INVALID"]);

/** Repair guidance is derived from current owner-scoped draft bytes and durable
 * tool observations, never from provider prose or a new execution authority.
 * A stale verification/patch result is not a diagnosis of changed source.
 * No extra model ordinal, retry allowance, source write or verification is
 * created by this helper. */
export function currentZoeAgentRepairStrategy(input:Readonly<{
  draftSha256:string;drafts:ReadonlyMap<string,Draft>;observations:readonly Observation[];
  syntaxDiagnostics:readonly unknown[];dependencyIssue:unknown;policyDiagnostics:readonly unknown[];
}>) {
  const {draftSha256,drafts,observations}=input;
  const latestVerification=[...observations].reverse().find(o=>typeof o.arguments.draftSha256==="string");
  const verification=latestVerification?.arguments.draftSha256===draftSha256?latestVerification:undefined;
  const verificationInstruction=verification&&Object.hasOwn(verificationInstructions,verification.action)?verificationInstructions[verification.action]:undefined;
  const latestMutation=[...observations].reverse().find(o=>["stage","patch","propose-rejected","unstage","standalone-draft-prepared"].includes(o.action));
  const response=record(latestMutation?.response);
  // Only the most recent failed mutation of the exact current overlay may
  // supply patch recovery evidence. Never resurrect an older rejected patch.
  const isCurrentPatchFailure=(response:Record<string,unknown>|undefined):response is Record<string,unknown>&{error:string;path:string;sha256:string}=>!!(response&&response.repairDraftSha256===draftSha256&&typeof response.error==="string"&&patchErrors.has(response.error)&&typeof response.sha256==="string"&&/^[a-f0-9]{64}$/.test(response.sha256)&&typeof response.path==="string"&&(!drafts.has(response.path)||zoeSourceSha256(drafts.get(response.path)!.content)===response.sha256));
  const patch=isCurrentPatchFailure(response)?response:undefined;
  const kind=input.syntaxDiagnostics.length?"syntax":input.dependencyIssue?"dependency":input.policyDiagnostics.length?"source-policy":verificationInstruction?verification!.action:patch?"patch":null;
  if(!kind)return undefined;
  const instruction=kind==="syntax"?verificationInstructions["candidate-syntax-rejected"]:kind==="dependency"?"Correct the exact current manifest field or missing approved native dependency. Preserve trusted scripts, exact version requirements and lockfile authority. Do not install unapproved packages.":kind==="source-policy"?"Correct the current source-policy location while preserving the requested feature and security boundary. Do not move prohibited behavior to another file.":verificationInstruction??"Correct the exact rejected patch selector; the failed patch batch did not mutate source.";
  let consecutiveNonCorrections=0;
  for(let i=observations.length-1;i>=0;i--){
    const o=observations[i]!;
    if(!inspectionActions.has(o.action)&&!((["patch","propose-rejected"].includes(o.action))&&isCurrentPatchFailure(record(o.response))))break;
    consecutiveNonCorrections++;
  }
  // This is a strategy switch within the original budget, not an extension of
  // the existing no-progress guard. A genuinely missing range remains readable.
  const repeatedCompiler=kind===verification?.action&&repeatedCompilerRejection(verification,observations,drafts);
  const repeatedSyntax=kind==="syntax"&&repeatedSyntaxRejection(observations,draftSha256,input.syntaxDiagnostics);
  const alternate=consecutiveNonCorrections>=2||repeatedCompiler||repeatedSyntax;
  let patchRecovery:PatchRecovery|undefined;
  if(patch){
    const path=patch.path;
    const draft=drafts.get(path);
    // Staged-source pages are never fabricated from an old model's proposed
    // anchor. All offsets and bytes refer to the exact current file.
    const current=draft&&patch.sha256===zoeSourceSha256(draft.content)?draft:undefined;
    const offsets=Array.isArray(patch.matchingOffsets)?patch.matchingOffsets.filter((v):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0&&(!current||v<current.content.length)).slice(0,32):[];
    const point=current?(offsets[0]??(typeof patch.requestedOffset==="number"&&Number.isSafeInteger(patch.requestedOffset)&&patch.requestedOffset>=0&&patch.requestedOffset<=current.content.length?patch.requestedOffset:undefined)):undefined;
    let sourcePage:PatchRecoveryPage|undefined;
    if(current){
      // If the whole file is short, return it rather than sending the model
      // on another paid inspection. Otherwise use a precise bounded page.
      const length=current.content.length;
      if(length<=1600||point!==undefined){
        let offset=length<=1600?0:Math.max(0,point!-320),end=length<=1600?length:Math.min(length,point!+480);
        if(offset>0&&/[\uDC00-\uDFFF]/.test(current.content[offset]??""))offset--;
        if(end<length&&/[\uDC00-\uDFFF]/.test(current.content[end]??""))end++;
        sourcePage={path:current.path,sha256:patch.sha256,offset,totalCharacters:length,content:current.content.slice(offset,end),nextOffset:end<length?end:null,source:"staged"};
      }
    }
    patchRecovery={error:patch.error,path,sha256:patch.sha256,matchingOffsets:offsets,moreMatches:patch.moreMatches===true,...(sourcePage?{sourcePage}:{}),instruction:"The rejected batch was not applied. Never retry its selector unchanged. Use the current exact bytes and SHA-256; choose an intended matching offset only after inspecting it. If the anchor is absent, choose a new exact anchor or stage a complete current file when permitted. A full replacement must preserve unrelated content and obey all saved-source inspection and path guards. Never infer an intended occurrence from an offset alone."};
  }
  return {kind,instruction,mode:alternate?"change-repair-method":"diagnose-and-repair",...(patchRecovery?{patchRecovery}:{}),nextAction:repeatedSyntax?
    "A changed candidate was rejected with the same current syntax diagnostic codes and paths. The previous correction did not remove that syntax error pattern. Reassess the exact line, column and source excerpt, compare the preceding repair observations and choose a different evidence-supported correction. Do not repeat the previous edit or submit an unchanged draft; inspect only missing prerequisites, stay inside existing repair scope and verify the corrected source again.":repeatedCompiler?
    "A changed candidate was rejected with the same compiler codes, staged paths and reported subjects. The previous correction did not remove that diagnostic pattern. Reassess the actual current expression, importer/exporter or dependency API contract and compare the preceding repair observations. Choose a different evidence-supported correction; do not repeat the previous edit or make unrelated changes. A matching pattern is not proof of the same underlying error. Inspect only missing prerequisites, stay inside existing repair scope and verify the corrected source again.":alternate?
    "The last actions inspected source or rejected a patch without a source correction. Change repair method now: if the current evidence establishes the cause, use one concrete exact patch, or stage a complete corrected visible file when permitted. If the current diagnosis truly lacks necessary evidence, request only the specific missing range or contract. Do not repeat already returned pages, the rejected selector, or an unchanged proposal. Do not make speculative edits merely to avoid a pause.":
    "Use one evidence-supported repair action. Inspect only a missing prerequisite. Verify changed source using the existing gates, then continue unfinished implementation; no diagnostic or strategy is proof of a completed application."};
}
