import { assertAiJsonInputEnvelope, AiJsonInputEnvelopeError, type AiJsonRequest } from "@zoeskoul/ai-json";

/** Only failures known to precede reservation/dispatch can change a request at
 * the SAME ordinal. Unknown provider outcomes, held reservations and receipt
 * failures must continue through the existing journal, never this recovery. */
export function isZoeAgentContextPreflightRejection(error: unknown): boolean {
  if (!(error instanceof Error) || !("code" in error)) return false;
  return (error.name === "AiJsonInputEnvelopeError" && error.code === "AI_INPUT_PAYLOAD_TOO_LARGE") ||
    (error.name === "MeteredAiJsonError" && error.code === "AI_METERING_INPUT_CEILING_EXCEEDED");
}

type JsonRecord = Record<string, unknown>;
export type ZoeCompilerRepairSourcePage = Readonly<{path:string;offset:number;totalCharacters:number;content:string;nextOffset:number|null}>;
/** Exact UTF-16 pages around authenticated compiler locations. Repeated nearby
 * diagnostics share a page. This is a model context view, never an edit or
 * inspection-coverage grant. The complete source remains in the checkpoint. */
export function standaloneCompilerRepairSourcePages(
  diagnostics:readonly {path:string;line?:number;column?:number}[],
  drafts:ReadonlyMap<string,{content:string}>,
):ZoeCompilerRepairSourcePage[]{
  const pages:ZoeCompilerRepairSourcePage[]=[];
  for(const diagnostic of diagnostics){
    const text=drafts.get(diagnostic.path)?.content;
    if(text===undefined || typeof diagnostic.line!=="number" || !Number.isSafeInteger(diagnostic.line) || diagnostic.line<1)continue;
    let start=0;
    for(let line=1;line<diagnostic.line;line++){
      const newline=text.indexOf("\n",start);
      if(newline<0){start=-1;break;}
      start=newline+1;
    }
    if(start<0)continue;
    const newline=text.indexOf("\n",start),end=newline<0?text.length:newline;
    const column=typeof diagnostic.column==="number"&&Number.isSafeInteger(diagnostic.column)?Math.max(0,diagnostic.column-1):0;
    const position=Math.min(end,start+column);
    if(pages.some(page=>page.path===diagnostic.path&&page.offset<=position&&position<page.offset+page.content.length))continue;
    let offset=Math.max(0,position-320),stop=Math.min(text.length,position+480);
    if(offset>0&&/[\uDC00-\uDFFF]/.test(text[offset]??""))offset--;
    if(stop<text.length&&/[\uDC00-\uDFFF]/.test(text[stop]??""))stop++;
    pages.push({path:diagnostic.path,offset,totalCharacters:text.length,content:text.slice(offset,stop),nextOffset:stop<text.length?stop:null});
  }
  return pages;
}
const record = (value: unknown): value is JsonRecord => !!value && typeof value === "object" && !Array.isArray(value);
const bytes = (value: string) => Buffer.byteLength(value, "utf8");
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

/** Manifest information is source data, not dependency approval or installed API evidence. */
export function declaredZoeDependencyVersions(text:string|undefined) {
  if(text===undefined)return null;
  let parsed:unknown;try{parsed=JSON.parse(text);}catch{return null;}
  if(!record(parsed))return null;
  const packages:Array<{name:string;version:string|null;kind:"runtime"|"development"}>=[];
  for(const [key,kind] of [["dependencies","runtime"],["devDependencies","development"]] as const){
    const deps=parsed[key];if(!record(deps))continue;
    for(const [name,value] of Object.entries(deps).sort(([a],[b])=>a.localeCompare(b))){
      if(!/^(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/.test(name)||name.length>214)continue;
      // Exact declared semver only. Never copy registry URLs or file references.
      const version=typeof value==="string"&&/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(value)&&value.length<=100?value:null;
      packages.push({name,version,kind});
    }
  }
  return {packageManager:typeof parsed.packageManager==="string"&&/^(?:pnpm|npm|yarn)@\d+\.\d+\.\d+$/.test(parsed.packageManager)?parsed.packageManager:null,packages};
}
export type ZoeRepairReadCoverage=Readonly<{path:string;ranges:readonly {start:number;end:number}[];totalCharacters:number}>;
/** Durable tool-return evidence for the current exact text. It does not claim
 * that every returned byte survived context compaction or reached the model. */
export function standaloneRepairReadCoverage(observations:readonly {action:string;response:unknown}[],drafts:ReadonlyMap<string,{content:string}>):ZoeRepairReadCoverage[]{
  const byPath=new Map<string,Array<{start:number;end:number}>>();
  for(const observation of observations){
    if(observation.action!=="read_staged"||!record(observation.response))continue;
    const r=observation.response;
    if(r.source!=="staged"||typeof r.path!=="string"||typeof r.content!=="string"||typeof r.offset!=="number"||!Number.isSafeInteger(r.offset)||r.offset<0)continue;
    const current=drafts.get(r.path)?.content;
    const end=r.offset+r.content.length;
    if(current===undefined||r.offset>current.length||end>current.length||current.slice(r.offset,end)!==r.content||end===r.offset)continue;
    const ranges=byPath.get(r.path)??[];ranges.push({start:r.offset,end});byPath.set(r.path,ranges);
  }
  return [...byPath.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([path,ranges])=>{
    const merged:Array<{start:number;end:number}>=[];
    for(const range of ranges.sort((a,b)=>a.start-b.start||a.end-b.end)){
      const last=merged.at(-1);if(last&&range.start<=last.end)last.end=Math.max(last.end,range.end);else merged.push({...range});
    }
    return {path,ranges:merged,totalCharacters:drafts.get(path)!.content.length};
  });
}
export function standaloneRepairReadAlreadyReturned(coverage:readonly ZoeRepairReadCoverage[],path:string,offset:number,limit:number):boolean{
  const entry=coverage.find(x=>x.path===path);
  if(!entry||!Number.isSafeInteger(offset)||offset<0||offset>entry.totalCharacters||!Number.isSafeInteger(limit)||limit<1||limit>24000)return false;
  const end=Math.min(entry.totalCharacters,offset+limit);
  return end>offset&&entry.ranges.some(r=>r.start<=offset&&r.end>=end);
}

// Page source data, not application files. Non-source feedback (including
// compiler diagnostics and rejection codes) is retained whole or not included.
function sourcePage(value: unknown, maxCharacters: number): unknown {
  if (Array.isArray(value)) return value.map(entry => sourcePage(entry, maxCharacters));
  if (!record(value)) return value;
  const output: JsonRecord = Object.fromEntries(Object.entries(value).map(([key, entry]) =>
    [key, sourcePage(entry, maxCharacters)]));
  if (typeof value.path === "string" && typeof value.content === "string" && value.content.length > maxCharacters) {
    const offset = typeof value.offset === "number" ? value.offset : 0;
    // Keep UTF-16 tool offsets accurate without splitting a surrogate pair.
    const content = value.content.slice(0, maxCharacters).replace(/[\uD800-\uDBFF]$/, "");
    output.content = content;
    output.nextOffset = offset + content.length;
    output.contextPage = true;
  }
  return output;
}
function largestSource(value: unknown): number {
  if (Array.isArray(value)) return value.reduce<number>((max, entry) => Math.max(max, largestSource(entry)), 0);
  if (!record(value)) return 0;
  return Math.max(typeof value.path === "string" && typeof value.content === "string" ? value.content.length : 0,
    ...Object.values(value).map(largestSource));
}

/** The target is derived from a rejected request, not a new project limit.
 * This constructs a smaller view of the SAME durable context. Original user
 * request, system, schema, capability evidence, draft manifest and inspection
 * state are not mutated. All omitted source remains readable via existing tools. */
export function compactZoeAgentContext(request: AiJsonRequest, targetUserBytes: number): AiJsonRequest | null {
  let full: unknown;
  try { full = JSON.parse(request.user); } catch { return null; }
  if (!record(full) || typeof full.instruction !== "string" || !Array.isArray(full.observations) ||
      !Array.isArray(full.stagedFiles)) return null;
  const compact: JsonRecord = {
    ...full,
    conversation: [], observations: [], prefetchedSources: [],
    ...(Array.isArray(full.currentStagedSources) ? {currentStagedSources: []} : {}),
    ...(Array.isArray(full.compilerRepairSourcePages) ? {compilerRepairSourcePages: []} : {}),
    contextWindow: {
      compacted: true,
      instruction: "This is a smaller context page, not a change to the task or saved files. All staged files and source inspection state remain intact. Older observations and source text may be omitted. A contextPage or nextOffset identifies partial source; contextOmittedPaths lists pages not included. Use read or read_staged with the precise path/offset and smaller limit only if needed for your next change. Complete returned files can be used immediately; you do not need to retrieve all omitted source before implementing. fullyReadPaths records server inspection coverage, not all text visible in this model call. Use list for omitted paths and read for already-inspected source. Do not recreate files merely because their text is absent. Continue the original task using actual retained files and build evidence.",
    },
  };
  delete compact.initialInventory;
  delete compact.compilerRepairReadCoverage;
  const fits = () => bytes(JSON.stringify(compact)) <= targetUserBytes;
  if (!fits()) return null;
  const selected = new Map<number, unknown>();
  const addObservation = (index: number, value: unknown, replace = false) => {
    if (selected.has(index) && !replace) return true;
    const previous = selected.get(index);
    const hadPrevious = selected.has(index);
    selected.set(index, value);
    compact.observations = [...selected].sort(([a], [b]) => a - b).map(([, entry]) => entry);
    if (fits()) return true;
    if(hadPrevious)selected.set(index,previous);else selected.delete(index);
    compact.observations = [...selected].sort(([a], [b]) => a - b).map(([, entry]) => entry);
    return false;
  };
  const tryPage = (value: unknown, add: (page: unknown) => boolean) => {
    if (add(value)) return true;
    let size = largestSource(value);
    if (!size) return false;
    while (size > 0) {
      size = Math.floor(size / 2);
      if (add(sourcePage(value, size))) return true;
    }
    return false;
  };
  const observations = full.observations;
  // Preserve authoritative verification feedback before less important source
  // pages. Do not silently remove the most recent compiler/runtime diagnosis.
  let latestVerification = -1;
  for (let index = observations.length - 1; index >= 0; index--) {
    const observation = observations[index];
    if (record(observation) && record(observation.arguments) && typeof observation.arguments.draftSha256 === "string") {
      latestVerification = index; break;
    }
  }
  if (latestVerification >= 0 && !addObservation(latestVerification, observations[latestVerification])) return null;
  const last = observations.length - 1;
  const addArray = (key: string, entry: unknown, prepend = false) => {
    const old = array(compact[key]);
    compact[key] = prepend ? [entry, ...old] : [...old, entry];
    if (fits()) return true;
    compact[key] = old;
    return false;
  };
  const conversation = array(full.conversation);
  const addConversation=()=>{
    for(let index=conversation.length-1;index>=0;index--)if(!addArray("conversation",conversation[index],true))break;
  };
  const compilerRepair=Array.isArray(full.compilerRepairSourcePages);
  // On a rejected exact standalone candidate, preserve the actual source at
  // the compiler locations before optional conversation/history. Never truncate
  // a location page into a prefix that no longer contains the reported code.
  if(compilerRepair){
    const pages=array(full.compilerRepairSourcePages);
    for(const page of pages)addArray("compilerRepairSourcePages",page);
    // For an early syntax rejection the current diagnostic and at least its
    // first exact location page must travel together. Fail before dispatch
    // rather than pay for a context that cannot show the known repair site.
    if(array(full.currentSyntaxDiagnostics).length&&pages.length&&!array(compact.compilerRepairSourcePages).includes(pages[0]))return null;
  }
  // Chat history is useful, but never spend the source budget on it before
  // the exact tool result requested by the model. The original task is fixed.

  // Keep actionable feedback even when a later read returned a lot of source.
  // Do not fill the window with repeated copies of stale read observations.
  const isRead = (value:unknown) => record(value) && ["read","read_staged","read_many","inspect","list","search"].includes(String(value.action));
  for(let index=last;index>=0;index--){
    if(index!==latestVerification && !isRead(observations[index])){tryPage(observations[index],page=>addObservation(index,page));break;}
  }
  // Full current source comes before historical reads. In a repair the caller
  // ranks compiler-affected files and their local imports first.
  const selectedPaths={currentStagedSources:new Set<string>(),prefetchedSources:new Set<string>()};
  const omitted:Array<{key:string;value:unknown}>=[];
  function addSource(key:"currentStagedSources"|"prefetchedSources",value:unknown) {
    if(addArray(key,value)){
      if(record(value)&&typeof value.path==="string"&&value.nextOffset==null)selectedPaths[key].add(value.path);
    }else omitted.push({key,value});
  }
  // A requested page must win over speculative staged prefixes too. In a
  // constrained window a large unrelated draft can otherwise starve that
  // page indefinitely, even though the model repeatedly pays to request it.
  const staged=array(full.currentStagedSources);
  const repairTargets=new Set<string>();
  if(compilerRepair)for(const page of array(full.compilerRepairSourcePages))if(record(page)&&typeof page.path==="string")repairTargets.add(page.path);
  if(compilerRepair&&latestVerification>=0){
    const rejection=observations[latestVerification];
    if(record(rejection)&&record(rejection.response))for(const d of array(rejection.response.diagnostics))if(record(d)&&typeof d.path==="string")repairTargets.add(d.path);
  }
  const prioritized=new Set<unknown>();
  if(compilerRepair)for(const value of staged){
    if(record(value)&&typeof value.path==="string"&&repairTargets.has(value.path)){
      addSource("currentStagedSources",value);prioritized.add(value);
    }
  }
  let latestReadIndex=-1;
  for(let index=last;index>=0;index--)if(isRead(observations[index])){latestReadIndex=index;break;}
  const latestRead=observations[latestReadIndex];
  let requestedStaged:unknown;
  if(record(latestRead)&&latestRead.action==="read_staged"&&record(latestRead.arguments)&&
      record(latestRead.response)&&typeof latestRead.response.content==="string"){
    const path=latestRead.arguments.path;
    requestedStaged=staged.find(value=>record(value)&&value.path===path&&value.nextOffset===null);
    if(requestedStaged!==undefined&&!prioritized.has(requestedStaged))addSource("currentStagedSources",requestedStaged);
  }
  function packRequestedInspection(index:number,observation:unknown):boolean {
    if(!record(observation)||observation.action!=="inspect"||!record(observation.response)||!Array.isArray(observation.response.reads))
      return tryPage(observation,page=>addObservation(index,page));
    if(addObservation(index,observation))return true;
    const response=observation.response;
    const pages=response.reads as unknown[];
    const chosen=new Map<number,unknown>();
    const build=()=>{
      const delivered=pages.flatMap((_,i)=>chosen.has(i)?[chosen.get(i)]:[]);
      const incomplete=new Set<string>(array(response.remainingPaths).filter((p):p is string=>typeof p==="string"));
      for(const [i,page] of pages.entries()){
        if(!record(page)||typeof page.path!=="string")continue;
        const retained=chosen.get(i);
        if(!record(retained)||retained.contextPage===true||retained.nextOffset!=null)incomplete.add(page.path);
      }
      return {...observation,response:{...response,reads:delivered,remainingPaths:[...incomplete],
        complete:false,contextPage:true,contextOmittedPaths:pages.flatMap((p,i)=>!chosen.has(i)&&record(p)&&typeof p.path==="string"?[p.path]:[])}};
    };
    const add=(i:number,page:unknown)=>{
      chosen.set(i,page);
      if(addObservation(index,build(),true))return true;
      chosen.delete(i);return false;
    };
    // Small complete files (schema, config, server modules) are usable for
    // implementation immediately. Do not halve every file just because a
    // single large route does not fit. Preserve the original response order.
    const order=pages.map((page,i)=>({i,size:largestSource(page)})).sort((a,b)=>a.size-b.size||a.i-b.i);
    // Respect explicit request order for the first complete page when it fits.
    // If it cannot fit alone, retain smaller actionable files and page it.
    if(pages.length)add(0,pages[0]);
    for(const {i} of order)if(!chosen.has(i))add(i,pages[i]);
    for(const {i,size} of order){
      if(chosen.has(i)||size===0)continue;
      let length=size;
      while(length>1){
        length=Math.floor(length/2);
        if(add(i,sourcePage(pages[i],length)))break;
      }
    }
    return chosen.size>0;
  }
  if(latestReadIndex>=0){
    const observation=observations[latestReadIndex];
    const alreadyVisible=record(observation)&&record(observation.arguments)&&observation.action==="read_staged"&&
      typeof observation.arguments.path==="string"&&selectedPaths.currentStagedSources.has(observation.arguments.path);
    if(!alreadyVisible&&packRequestedInspection(latestReadIndex,observation)){
      const retained=selected.get(latestReadIndex);
      if(record(retained)&&record(retained.response)){
        const response=retained.response;
        const pages=retained.action==="read"?[response]:retained.action==="inspect"?array(response.reads):
          retained.action==="read_many"?array(response.reads).map(item=>record(item)?item.result:null):[];
        for(const page of pages){
          if(record(page)&&typeof page.path==="string"&&page.offset===0&&page.nextOffset===null&&
              typeof page.content==="string"&&page.content.length===page.totalCharacters&&
              page.content!=="[already staged; reread if needed]")selectedPaths.prefetchedSources.add(page.path);
        }
      }
    }
  }
  for(const value of staged)if(value!==requestedStaged&&!prioritized.has(value))addSource("currentStagedSources",value);
  compact.currentStagedSources=array(compact.currentStagedSources).sort((a,b)=>staged.indexOf(a)-staged.indexOf(b));
  if(!Array.isArray(full.currentStagedSources))delete compact.currentStagedSources;
  // Full current affected source and the requested page precede older chat
  // in a compiler repair. The original user request remains mandatory.
  for(const value of array(full.prefetchedSources)){
    if(record(value)&&typeof value.path==="string"&&selectedPaths.prefetchedSources.has(value.path))continue;
    addSource("prefetchedSources",value);
  }
  if(compilerRepair){
    for(const entry of array(full.compilerRepairReadCoverage))addArray("compilerRepairReadCoverage",entry);
  }
  // Retain a truthful inventory page even if a very large manifest cannot fit.
  if (record(full.initialInventory) && Array.isArray(full.initialInventory.entries)) {
    const inventory=full.initialInventory;
    const inventoryEntries=full.initialInventory.entries;
    let count=inventoryEntries.length;
    while(count>0){
      compact.initialInventory={...inventory,entries:inventoryEntries.slice(0,count),
        nextOffset:count<inventoryEntries.length?count:inventory.nextOffset};
      if(fits())break;
      delete compact.initialInventory;count=Math.floor(count/2);
    }
  }
  // Use the remaining space for source the model actually asked to inspect,
  // avoiding copies of fully visible source. Preserve newest evidence first.
  for(let index=last;index>=0;index--){
    const observation=observations[index];
    if(index===latestVerification||selected.has(index))continue;
    if(record(observation)&&record(observation.arguments)&&typeof observation.arguments.path==="string"&&((observation.action==="read_staged"&&selectedPaths.currentStagedSources.has(observation.arguments.path))||(observation.action==="read"&&selectedPaths.prefetchedSources.has(observation.arguments.path))))continue;
    // Ignore earlier empty inspect batches and batches already represented by
    // complete saved source; the complete checkpoint is not changed.
    if(record(observation)&&observation.action==="inspect"&&record(observation.response)){
      const pages=array(observation.response.reads);
      if(!pages.some(p=>record(p)&&typeof p.content==="string"&&typeof p.path==="string"&&!selectedPaths.prefetchedSources.has(p.path)))continue;
    }
    if(record(observation)&&observation.action==="inspect")packRequestedInspection(index,observation);
    else tryPage(observation,page=>addObservation(index,page));
  }
  for(const {key,value} of omitted)tryPage(value,page=>addArray(key,page));
  addConversation();
  const user = JSON.stringify(compact);
  return bytes(user) < bytes(request.user) ? {...request, user} : null;
}

/** First attempt uses the exact existing replay envelope. Only a known
 * pre-dispatch context refusal opens another, smaller request at that ordinal.
 * The metered executor still counts provider tokens and owns every reservation.
 * Shrinking strictly decreases serialized bytes, so this loop is finite. */
export async function generateZoeAgentStepWithContextRecovery<T>(
  request: AiJsonRequest, stepIndex: number,
  generate: (request: AiJsonRequest, stepIndex: number) => Promise<T>,
  maxPayloadBytes?:number,
  // Optional server-owned context sizing hint. A new source focus can grow
  // it; only a known pre-dispatch refusal can trigger a same-ordinal retry.
  // Caller retains it with the next consumed ordinal, never before dispatch.
  budget?:{maxUserBytes?:number},
): Promise<T> {
  let candidate = request;
  // Fit the complete envelope before entering billing. The same reviewed
  // transport cap is supplied by the server; this is not a second project cap.
  if(maxPayloadBytes!==undefined){
    const overhead=assertAiJsonInputEnvelope({...request,user:""},maxPayloadBytes).totalUtf8Bytes;
    if(bytes(request.user)>maxPayloadBytes-overhead){
      const packed=compactZoeAgentContext(request,maxPayloadBytes-overhead);
      if(!packed)throw new AiJsonInputEnvelopeError("AI_INPUT_PAYLOAD_TOO_LARGE");
      candidate=packed;
    }
  }
  let learned=budget?.maxUserBytes;
  if(budget){
    // A prior accepted page size is a scheduling hint, not a permanent
    // ceiling on subsequent source. Build a deterministic current-source
    // view from the same durable checkpoint on every ordinal. This also
    // recovers checkpoints compacted under the old short-text ceiling.
    let full:unknown;try{full=JSON.parse(request.user);}catch{full=null;}
    if(record(full)&&Array.isArray(full.observations)&&Array.isArray(full.stagedFiles)){
      const observations=full.observations;
      const latestSource=[...observations].reverse().find(item=>record(item)&&
        ["read","read_staged","read_many","inspect"].includes(String(item.action))&&largestSource(item)>0);
      const latestEvidence=[...observations].reverse().find(item=>record(item)&&record(item.arguments)&&typeof item.arguments.draftSha256==="string");
      const latestAction=observations.at(-1);
      const focus={...full,conversation:[],observations:[...new Set([latestSource,latestEvidence,latestAction].filter(x=>x!==undefined))]};
      // Reserve packing room for the actual requested source and current
      // working files, rather than doubling history. Bytes are only a view
      // packing hint: provider token counting still decides admissibility.
      const focusTarget=bytes(JSON.stringify(focus))+2048;
      const desired=Math.min(bytes(candidate.user),Math.max(learned??0,focusTarget));
      if(bytes(candidate.user)>desired){
        const packed=compactZoeAgentContext(request,desired);
        if(packed)candidate=packed;
      }
      // A fresh focus may now be larger than the old compacted page. On a
      // count-only refusal, recover below as before without advancing ordinal.
      learned=desired;
    }else if(learned!==undefined&&bytes(candidate.user)>learned){
      const packed=compactZoeAgentContext(request,learned);
      if(packed)candidate=packed;
      else learned=undefined;
    }
  }
  for (;;) {
    try {
      const result=await generate(candidate, stepIndex);
      if(budget){if(learned===undefined)delete budget.maxUserBytes;else budget.maxUserBytes=learned;}
      return result;
    }
    catch (error) {
      if (!isZoeAgentContextPreflightRejection(error)) throw error;
      const target=Math.floor(bytes(candidate.user)*3/4);
      const smaller = compactZoeAgentContext(request,target);
      if (!smaller || bytes(smaller.user) >= bytes(candidate.user)) throw error;
      candidate = smaller;
      learned=target;
    }
  }
}
