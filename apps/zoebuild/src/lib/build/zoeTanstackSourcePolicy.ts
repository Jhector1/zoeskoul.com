import {zoeSourceLineExcerpt} from "./zoeProjectFileTools";

/**
 * E4A: conservative, server-authoritative edit boundary for TanStack Start UI.
 * Backend routes, server functions, secrets, router bootstrap and generated files
 * are NOT part of an ordinary content/design edit. Those require a separate
 * capability-aware workflow with their own authorization and compilation checks.
 * This is a structural preflight; the trusted build must still compile changes.
 */
const SEGMENT = /^[A-Za-z][A-Za-z0-9_-]*$/;
const ROUTE_SEGMENT = /^[a-z][a-z0-9-]{0,47}$/;
const ROUTE_PARAM = /^\$[A-Za-z][A-Za-z0-9_]{0,47}$/;
const ROUTE_DECLARATION = /\bcreateFileRoute\s*\(\s*(["'`])([^"'`\r\n]+)\1\s*\)/g;

type RootRelativeAnchor = Readonly<{offset:number;value:string}>;

function expressionEnd(content:string,start:number):number {
  let depth=1;
  for(let i=start;i<content.length;i++){
    const ch=content[i]!;
    if(ch==='"'||ch==="'"||ch==="`"){
      const quote=ch;i++;
      while(i<content.length){
        if(content[i]==="\\"){i+=2;continue;}
        if(content[i]===quote)break;
        i++;
      }
      if(i>=content.length)return -1;
      continue;
    }
    if(ch==="{")depth++;
    else if(ch==="}"&&--depth===0)return i;
  }
  return -1;
}

/** Extract exact root-relative href expressions. Existing source may retain
 * identical occurrences; only newly introduced destinations are violations. */
function rootRelativeAnchors(content:string):RootRelativeAnchor[] {
  const anchors:RootRelativeAnchor[]=[];
  const attribute=/\bhref\s*=\s*/g;
  let match:RegExpExecArray|null;
  while((match=attribute.exec(content))){
    const start=match.index;
    const index=attribute.lastIndex;
    const quote=content[index];
    if(quote==='"'||quote==="'"){
      const end=content.indexOf(quote,index+1);
      if(end<0){attribute.lastIndex=index+1;continue;}
      const value=content.slice(index+1,end);
      if(value.startsWith("/"))anchors.push({offset:start,value:`${quote}${value}${quote}`});
      attribute.lastIndex=end+1;
      continue;
    }
    if(quote==="{"){
      const end=expressionEnd(content,index+1);
      if(end<0)break;
      const expression=content.slice(index+1,end).trim();
      if((expression.startsWith('"/')||expression.startsWith("'/")||expression.startsWith("`/"))){
        anchors.push({offset:start,value:`{${expression}}`});
      }
      attribute.lastIndex=end+1;
    }
  }
  return anchors;
}

function newRootRelativeAnchors(content:string,baseline:string):RootRelativeAnchor[] {
  const remaining=new Map<string,number>();
  for(const anchor of rootRelativeAnchors(baseline))remaining.set(anchor.value,(remaining.get(anchor.value)??0)+1);
  const added:RootRelativeAnchor[]=[];
  for(const anchor of rootRelativeAnchors(content)){
    const count=remaining.get(anchor.value)??0;
    if(count>0)remaining.set(anchor.value,count-1);
    else added.push(anchor);
  }
  return added;
}
const SOURCE_FOLDERS = new Set([
  "components", "layouts", "hooks", "data", "lib", "utils", "context", "providers", "styles",
]);
const BLOCKED = new Set([
  "server", "functions", "api", "auth", "secrets", "secret", "node_modules", "dist",
  "generated", "__generated__", "config", "routetree", "env",
]);

export function isTanstackSourceWorkspace(paths: ReadonlySet<string>): boolean {
  return paths.has("src/router.tsx") && paths.has("src/routes/__root.tsx") &&
    !paths.has("src/main.tsx") && !paths.has("src/App.tsx");
}

function safeSegment(segment: string): boolean {
  return SEGMENT.test(segment) && !BLOCKED.has(segment.toLowerCase()) &&
    !segment.startsWith("_");
}

type TanstackRoutePattern = Readonly<{url:string; index:boolean; dynamic:boolean}>;

/** The expected client route pattern for a safe TSX page file. Dynamic params
 * are valid application source but are not literal preview-navigation targets. */
function routePattern(path: string): TanstackRoutePattern | null {
  if (!path.startsWith("src/routes/") || !path.endsWith(".tsx")) return null;
  const relative = path.slice("src/routes/".length, -".tsx".length);
  const segments = relative.split(/[/.]/);
  if (segments.some(s => (!ROUTE_SEGMENT.test(s) && !ROUTE_PARAM.test(s)) ||
      BLOCKED.has(s) || s === "route")) return null;
  const index = segments.at(-1) === "index";
  const navigable = index ? segments.slice(0, -1) : segments;
  if (navigable.includes("index")) return null;
  return {url:`/${navigable.join("/")}`,index,dynamic:navigable.some(s=>ROUTE_PARAM.test(s))};
}

/** The expected route pattern, including safe client-side `$param` segments. */
export function tanstackRoutePattern(path: string): string | null {
  return routePattern(path)?.url ?? null;
}

/** The expected public URL for a static, literal TSX page file. */
export function tanstackPageUrl(path: string): string | null {
  const route = routePattern(path);
  return route && !route.dynamic ? route.url : null;
}

/** Bounded literal page selection shared by semantic routing and reviewed edits.
 * The round trip through the existing source route policy rejects protected,
 * dynamic, ambiguous and noncanonical URL syntax without a second grammar. */
export const MAX_TANSTACK_PUBLIC_PAGE_URL_LENGTH = 256;
export function tanstackLiteralPageSourcePath(url: unknown): string | null {
  if (typeof url !== "string" || !url.startsWith("/") || url.length > MAX_TANSTACK_PUBLIC_PAGE_URL_LENGTH) return null;
  const candidate = url === "/" ? "src/routes/index.tsx" : `src/routes/${url.slice(1)}.tsx`;
  return tanstackPageUrl(candidate) === url ? candidate : null;
}

function safePageContent(path: string, content: string): boolean {
  const route = routePattern(path);
  if (!route || !/\bcomponent\s*:/.test(content) || /\bserver\s*:/.test(content)) return false;
  const declarations = Array.from(content.matchAll(ROUTE_DECLARATION));
  if (declarations.length !== 1) return false;
  const declared = declarations[0]?.[2];
  return declared === route.url || (route.index && route.url !== "/" && declared === `${route.url}/`);
}

/** Existing presentation source may be inspected and repaired even when it
 * contains a navigation defect. Protected routes and modules remain excluded. */
export type TanstackSourceScope = "standalone-draft";

/** Internal candidate authoring only. This is not a deployment, dependency,
 * credential or database grant. Keep ordinary reviewed UI edits unchanged. */
const APP_MODULE = /^src\/(?:server|functions|auth|services|lib)\/(?:[A-Za-z][A-Za-z0-9_-]*\/)*[A-Za-z][A-Za-z0-9_.-]*\.tsx?$/;
const APP_ROUTE = /^src\/routes\/(?:[a-z][a-z0-9-]*|\$[A-Za-z][A-Za-z0-9_]*)(?:[/.](?:[a-z][a-z0-9-]*|\$[A-Za-z][A-Za-z0-9_]*))*\.tsx?$/;
const PRISMA_SCHEMA = /^prisma\/(?:[A-Za-z][A-Za-z0-9_-]*\/)*[A-Za-z][A-Za-z0-9_-]*\.prisma$/;
const PRISMA_MIGRATION = /^prisma\/migrations\/[A-Za-z0-9_-]{1,255}\/migration\.sql$/;
export function isStandaloneMigrationPath(path:string):boolean {
  return PRISMA_MIGRATION.test(path) || path === "prisma/migrations/migration_lock.toml";
}
function standalonePath(path:string):boolean {
  if(path.includes("..") || path.includes("\\") || path.split("/").some(p=>/^(?:node_modules|dist|generated|__generated__|secrets?|env)$/i.test(p)))return false;
  return path==="package.json" || path==="prisma.config.ts" || path==="src/routes/__root.tsx" || APP_MODULE.test(path) || APP_ROUTE.test(path) || PRISMA_SCHEMA.test(path) || isStandaloneMigrationPath(path);
}
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
function canonical(value:unknown):unknown {
  if(Array.isArray(value))return value.map(canonical);
  if(record(value))return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
  return value;
}
/** Draft additions only: existing scripts, build controls and dependency
 * identities remain byte-equivalent in meaning. The existing lock bootstrap
 * must later approve and seal the exact manifest; a draft is not an approval. */
export type StandaloneDependencyDraftIssue = Readonly<{
  path: "package.json";
  code: "INVALID_MANIFEST" | "BUILD_CONTROL_CHANGED" | "INVALID_DEPENDENCY_SECTION" |
    "EXISTING_DEPENDENCY_CHANGED" | "INVALID_DEPENDENCY" | "PRISMA_VERSION_MISMATCH" | "DUPLICATE_DEPENDENCY" | "PRISMA_CLI_REQUIRED";
  field?: string;
  dependency?: string;
  expectedName?: string;
  instruction: string;
}>;
/** The same policy supplies both admission and actionable repair evidence.
 * Never include raw script bodies or arbitrary saved manifest values in feedback. */
export function standaloneDependencyDraftIssue(before:string,after:string):StandaloneDependencyDraftIssue|null {
  try{
    const old:unknown=JSON.parse(before),next:unknown=JSON.parse(after);
    if(!record(old)||!record(next))return {path:"package.json",code:"INVALID_MANIFEST",instruction:"Use a valid JSON object for the manifest."};
    const lanes=["dependencies","devDependencies"] as const;
    const controls=(r:Record<string,unknown>)=>Object.fromEntries(Object.entries(r).filter(([k])=>!lanes.some(l=>l===k)));
    const aControls=controls(old),zControls=controls(next);
    if(JSON.stringify(canonical(aControls))!==JSON.stringify(canonical(zControls))){
      const field=[...new Set([...Object.keys(aControls),...Object.keys(zControls)])].sort().find(k=>Object.hasOwn(aControls,k)!==Object.hasOwn(zControls,k)||JSON.stringify(canonical(aControls[k]))!==JSON.stringify(canonical(zControls[k])));
      const safeField=field&&/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(field)?field:undefined;
      const expectedName=field==="name"&&typeof old.name==="string"&&/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(old.name)?old.name:undefined;
      return {path:"package.json",code:"BUILD_CONTROL_CHANGED",...(safeField?{field:safeField}:{}),...(expectedName?{expectedName}:{}),instruction:"Restore the indicated top-level field to the saved manifest. Preserve every other saved build control and add only exact dependencies. Read the saved package.json if needed; patch the staged manifest, not the saved source."};
    }
    for(const lane of lanes){
      const a=old[lane]===undefined?{}:old[lane],z=next[lane]===undefined?{}:next[lane];
      if(!record(a)||!record(z))return {path:"package.json",code:"INVALID_DEPENDENCY_SECTION",field:lane,instruction:"Use an object of package names and version strings in this section."};
      for(const [k,v] of Object.entries(a))if(typeof v!=="string"||!Object.hasOwn(z,k)||z[k]!==v)return {path:"package.json",code:"EXISTING_DEPENDENCY_CHANGED",field:lane,dependency:k,instruction:"Restore this saved dependency and its exact existing version in the original section."};
      for(const [k,v] of Object.entries(z)){
        if(typeof v!=="string")return {path:"package.json",code:"INVALID_DEPENDENCY",field:lane,dependency:k,instruction:"Use a version string, not an object or other value."};
        if(Object.hasOwn(a,k))continue;
        if(!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(k)||["constructor","prototype","__proto__"].includes(k)||!/^\d+\.\d+\.\d+$/.test(v))return {path:"package.json",code:"INVALID_DEPENDENCY",field:lane,dependency:k,instruction:"Use a valid package name and an exact numeric major.minor.patch version, not a range, URL or local path."};
        if(["prisma","@prisma/client","@prisma/adapter-pg"].includes(k)&&v!=="7.8.0")return {path:"package.json",code:"PRISMA_VERSION_MISMATCH",field:lane,dependency:k,instruction:"Use the supported exact Prisma version 7.8.0."};
        const other=next[lane==="dependencies"?"devDependencies":"dependencies"];
        if(record(other)&&Object.hasOwn(other,k))return {path:"package.json",code:"DUPLICATE_DEPENDENCY",field:lane,dependency:k,instruction:"Declare a new dependency in only one dependency section."};
      }
    }
    return null;
  }catch{return {path:"package.json",code:"INVALID_MANIFEST",instruction:"Use a valid JSON object for the manifest."};}
}
/** Native tool readiness is separate from structural manifest policy. Drafts
 * can remain incomplete during staging; only a final native proposal must
 * declare the tool required by the existing trusted migration service. */
export function standaloneNativeToolIssue(manifest:string,paths:Iterable<string>):StandaloneDependencyDraftIssue|null {
  if(![...paths].some(p=>p==="prisma.config.ts"||/^prisma\/.+\.prisma$/.test(p)))return null;
  let parsed:unknown;
  try{parsed=JSON.parse(manifest);}catch{return {path:"package.json",code:"INVALID_MANIFEST",instruction:"Use a valid JSON manifest before native dependency preparation."};}
  if(!record(parsed))return {path:"package.json",code:"INVALID_MANIFEST",instruction:"Use a valid JSON manifest before native dependency preparation."};
  const dependencies=record(parsed.dependencies)?parsed.dependencies:{};
  const devDependencies=record(parsed.devDependencies)?parsed.devDependencies:{};
  if((dependencies.prisma??devDependencies.prisma)!=="7.8.0" || Object.hasOwn(dependencies,"@prisma/cli") || Object.hasOwn(devDependencies,"@prisma/cli")){
    return {path:"package.json",code:"PRISMA_CLI_REQUIRED",dependency:"prisma",instruction:"Native PostgreSQL migration preparation requires the exact npm package prisma at version 7.8.0, in dependencies or devDependencies. Remove any newly added @prisma/cli entry; it is not the supported CLI package. Preserve all saved build controls and dependencies and unrelated staged files. Patch the staged package.json, then propose again."};
  }
  return null;
}
export function validStandaloneDependencyDraft(before:string,after:string):boolean {
  return standaloneDependencyDraftIssue(before,after)===null;
}

export function isTanstackDraftPath(path: string, scope?:TanstackSourceScope): boolean {
  if(scope==="standalone-draft" && standalonePath(path))return true;
  if (path === "src/styles.css") return true;
  if (!path.startsWith("src/") || path.includes("\\") || path.includes("//")) return false;
  if (path.startsWith("src/routes/")) return routePattern(path) !== null;
  const parts = path.split("/");
  if (parts.length < 3 || !SOURCE_FOLDERS.has(parts[1]!)) return false;
  const basename = parts.at(-1)!;
  const dot = basename.lastIndexOf(".");
  if (dot <= 0) return false;
  const stem = basename.slice(0, dot), ext = basename.slice(dot + 1);
  if (!["ts", "tsx", "jsx", "css", "json"].includes(ext)) return false;
  if (ext === "json" && parts[1] !== "data") return false;
  return [...parts.slice(2, -1), stem].every(safeSegment);
}

/** The draft path is not an authorization to run or promote its contents. */
export function isTanstackInspectableSource(path: string, content: string, scope?:TanstackSourceScope): boolean {
  if(scope==="standalone-draft" && standalonePath(path))return true;
  return isTanstackDraftPath(path) && (!path.startsWith("src/routes/") || safePageContent(path, content));
}

/** Candidate validation is stricter than inspection eligibility. The same
 * candidate guard applies to new files and replacements; unchanged pre-existing
 * anchors are retained, while newly introduced destinations remain forbidden.
 * This is not an iframe security boundary or a substitute for compilation. */
export function isTanstackEditableSource(path: string, content: string, scope?:TanstackSourceScope, baselineContent = ""): boolean {
  return isTanstackInspectableSource(path, content, scope) &&
    (!/\.(?:tsx|jsx)$/.test(path) || newRootRelativeAnchors(content,baselineContent).length===0);
}

/** Model-facing explanation of the existing guard, never a new permission.
 * Coordinates are derived from the current private candidate (UTF-16 offsets).
 * The bounded source excerpt names the exact offending line for repair. */
export function tanstackSourcePolicyDiagnostic(path:string,content:string,scope?:TanstackSourceScope,baselineContent="") {
  if(!isTanstackInspectableSource(path,content,scope))return {path,code:"SOURCE_PATH_OR_SHAPE_DENIED" as const,
    instruction:"This source is not admitted by the current application source policy. Preserve unrelated files and use a supported application-owned path and source shape."};
  const match=/\.(?:tsx|jsx)$/.test(path)?newRootRelativeAnchors(content,baselineContent)[0]:undefined;
  if(!match)return null;
  const offset=match.offset;
  const line=content.slice(0,offset).split("\n").length,column=offset-content.lastIndexOf("\n",offset-1);
  const excerpt=zoeSourceLineExcerpt(content,line,column);
  return {path,code:"ROOT_RELATIVE_NAVIGATION" as const,offset,line,column,
    ...(excerpt?{excerpt:excerpt.text,startColumn:excerpt.startColumn}:{}),
    instruction:"The source policy matched a newly introduced root-relative href here. For internal navigation use the TanStack Router Link component with to (and params when needed). For application assets use the existing base-aware asset helper. Preserve the intended behavior and unchanged pre-existing source; do not change protected or generated files. Patch the current staged file, not the saved snapshot."};
}

/** New source files follow the same candidate boundary as replacements. */
export function isTanstackCreatableSource(path: string, content: string, scope?:TanstackSourceScope): boolean {
  if(scope==="standalone-draft" && (path==="package.json" || path==="src/routes/__root.tsx"))return false;
  return isTanstackEditableSource(path, content, scope);
}
