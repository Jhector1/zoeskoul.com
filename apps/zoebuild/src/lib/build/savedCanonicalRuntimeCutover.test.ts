import {describe,expect,it,vi,beforeEach,afterEach} from "vitest";
import {readFileSync} from "node:fs";
import {prepareSavedTanstackRuntimeCutover,CanonicalRuntimeCutoverError,verifyProjectDependencies} from "@zoeskoul/build-preparation";
import {BuildSourceConflictError,type BuildProjectReadPort,type BuildProjectSourceWritePort} from "@zoeskoul/build-application";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {bootstrapOwnedBuildProjectDependencyLock,type BuildDependencyLockExecutor} from "./bootstrapBuildProjectLockfile";
import {needsCanonicalRuntimeCutover} from "./sharedPreviewDependencyPreparation";

// Historical bytes are test evidence only, never a registered runtime.
const old = {
  "package.json": "{\n  \"name\": \"zoebuild-tanstack-reference\",\n  \"private\": true,\n  \"version\": \"0.0.0\",\n  \"type\": \"module\",\n  \"packageManager\": \"pnpm@10.33.0\",\n  \"scripts\": {\n    \"dev\": \"vite dev --host 0.0.0.0 --port 5173 --strictPort\",\n    \"build\": \"vite build && tsc --noEmit\",\n    \"preview\": \"vite preview --host 0.0.0.0\",\n    \"typecheck\": \"tsc --noEmit\",\n    \"cf-typegen\": \"wrangler types\"\n  },\n  \"dependencies\": {\n    \"@tanstack/react-router\": \"1.170.46\",\n    \"@tanstack/react-start\": \"1.169.4\",\n    \"react\": \"19.2.3\",\n    \"react-dom\": \"19.2.3\"\n  },\n  \"devDependencies\": {\n    \"@cloudflare/vite-plugin\": \"1.64.0\",\n    \"@types/react\": \"19.2.14\",\n    \"@types/react-dom\": \"19.2.3\",\n    \"@vitejs/plugin-react\": \"6.0.4\",\n    \"typescript\": \"6.0.3\",\n    \"vite\": \"8.1.5\",\n    \"wrangler\": \"4.156.1\"\n  }\n}\n",
  "vite.config.ts": "import { defineConfig } from \"vite\";\nimport { tanstackStart } from \"@tanstack/react-start/plugin/vite\";\nimport { cloudflare } from \"@cloudflare/vite-plugin\";\nimport react from \"@vitejs/plugin-react\";\n\n// Vite config executes in Node, but generated TS types intentionally include only\n// vite/client. Declare these server-side preview flags locally; no runtime shim.\ndeclare const process: {\n  readonly env: {\n    readonly ZOEBUILD_PREVIEW_BASE_PATH?: string;\n    readonly ZOEBUILD_PREVIEW_HMR_ENABLED?: string;\n  };\n};\n\nexport default defineConfig({\n  plugins: [\n    cloudflare({ viteEnvironment: { name: \"ssr\" } }),\n    tanstackStart({ router: { basepath: process.env.ZOEBUILD_PREVIEW_BASE_PATH?.replace(/\\/$/, \"\") || \"/\" } }),\n    react(),\n  ],\n  server: {\n    host: \"0.0.0.0\",\n    port: 5173,\n    strictPort: true,\n    // Current ZoeBuild iframe proxy cannot expose a Vite HMR WebSocket.\n    // Source changes are tracked through the authenticated runner sync.\n    // HMR stays off for immutable previews and ordinary projects. Only the\n    // Runner may inject this flag for a development lease AFTER a trusted\n    // WebSocket gateway is implemented and authenticated.\n    hmr: process.env.ZOEBUILD_PREVIEW_HMR_ENABLED === \"true\",\n  },\n});\n",
  "wrangler.jsonc": "{\n  \"$schema\": \"node_modules/wrangler/config-schema.json\",\n  \"name\": \"zoebuild-tanstack-reference-local\",\n  \"main\": \"@tanstack/react-start/server-entry\",\n  \"compatibility_date\": \"2026-10-01\",\n  \"compatibility_flags\": [\"nodejs_compat\"]\n}\n",
  "tsconfig.json": "{\n  \"compilerOptions\": {\n    \"target\": \"ES2022\",\n    \"lib\": [\"ES2022\", \"DOM\", \"DOM.Iterable\"],\n    \"module\": \"ESNext\",\n    \"moduleResolution\": \"Bundler\",\n    \"jsx\": \"react-jsx\",\n    \"strict\": true,\n    \"noEmit\": true,\n    \"skipLibCheck\": true,\n    \"esModuleInterop\": true,\n    \"allowSyntheticDefaultImports\": true,\n    \"resolveJsonModule\": true,\n    \"isolatedModules\": true,\n    \"types\": [\"vite/client\"]\n  },\n  \"include\": [\"src/**/*.ts\", \"src/**/*.tsx\", \"vite.config.ts\", \"worker-configuration.d.ts\"]\n}\n"
} as const;
const secret="cutover-test-project-approval-key-0123456789";
function file(name:string,content:string,parentId:string|null=null) {
  return {kind:"file" as const,id:name,name,parentId,content,createdAt:1,updatedAt:1};
}
function fixture():WorkspaceStateV2 {
  const pkg=JSON.parse(old["package.json"]);
  pkg.name="owner-application";pkg.dependencies.pg="8.22.0";pkg.scripts.custom="node tools/custom.js";
  return {version:2,language:"web",nodes:[file("package.json",JSON.stringify(pkg,null,2)+"\n"),
    file("vite.config.ts",old["vite.config.ts"]),file("tsconfig.json",old["tsconfig.json"]),file("wrangler.jsonc",old["wrangler.jsonc"]),
    file("pnpm-lock.yaml","old lock"),file("zoebuild-dependency-approval.json","old seal"),
    {kind:"folder",id:"src",name:"src",parentId:null,createdAt:1,updatedAt:1},
    file("router.tsx","export const originalRouter = 1;","src"),
    {kind:"folder",id:"routes",name:"routes",parentId:"src",createdAt:1,updatedAt:1},
    file("__root.tsx","export const preservedPage = 1;","routes"),
    {kind:"folder",id:"public",name:"public",parentId:null,createdAt:1,updatedAt:1},
    {...file("photo.png","","public"),binary:{encoding:"base64",data:"aGVsbG8=",mimeType:"image/png",sizeBytes:5}},
  ],openTabs:["wrangler.jsonc","router.tsx","pnpm-lock.yaml"],activeFileId:"wrangler.jsonc",entryFileId:"router.tsx",stdin:"",expanded:["src"],leftPct:26};
}
function root(ws:WorkspaceStateV2,name:string) {const n=ws.nodes.find(n=>n.kind==="file"&&n.parentId===null&&n.name===name);if(n?.kind!=="file")throw Error("missing "+name);return n;}
const scope={userId:"user_1",entitlements:[]};
function setup(workspace=fixture()) {
  type Project=NonNullable<Awaited<ReturnType<BuildProjectReadPort["getOwnedBuildProject"]>>>;
  const project={buildProjectId:"build_1",codeProjectId:"code_1",title:"Original",description:null,status:"draft",stackId:"tanstack-start-v1",sourceVersion:4,language:"web",updatedAt:"2026-12-04T00:00:00Z",entryPath:"src/router.tsx",activePath:"wrangler.jsonc",workspace,
    specification:{version:1,name:"Original",projectType:"fullstack-app",targets:["web"],requirements:{backend:true,database:false,auth:false,storage:false,payments:false,email:false,commerce:false},pages:["Home"],stackId:"tanstack-start-v1",deployment:{preference:"managed-runtime"}}} as Project;
  const read=vi.fn(async()=>project);const reader:BuildProjectReadPort={getOwnedBuildProject:read,listOwnedBuildProjects:async()=>[]};
  const execute=vi.fn<BuildDependencyLockExecutor>(async({request})=>({ok:true,result:{protocolVersion:1,operation:"dependency-lock-bootstrap",buildProjectId:request.buildProjectId,sourceVersion:request.sourceVersion,output:{path:"pnpm-lock.yaml",content:"lockfileVersion: '9.0'\n"}}}));
  const verify=vi.fn(async(_candidate:Parameters<NonNullable<Parameters<typeof bootstrapOwnedBuildProjectDependencyLock>[0]["canonicalRuntimeCutover"]>["verify"]>[0])=>true);
  type Write=BuildProjectSourceWritePort["saveOwnedBuildProjectSource"];
  const write=vi.fn<Write>(async input=>({sourceVersion:input.baseVersion+1,changed:true,workspaceChanged:true,updatedAt:"2026-12-04T00:00:00Z"}));
  return {project,read,execute,verify,write,input:{access:scope,buildProjectId:"build_1",actorKey:"u:actor",reader,writer:{saveOwnedBuildProjectSource:write},execute,nodeId:"new-lock",now:10,reconcileExisting:true,expectedSourceVersion:4,approvalSecret:secret,canonicalRuntimeCutover:{verify}}};
}
describe("saved canonical runtime cutover",()=>{
  beforeEach(()=>vi.stubEnv("ZOEBUILD_DEPENDENCY_APPROVAL_SECRET",secret));
  afterEach(()=>vi.unstubAllEnvs());
  it("changes only recognized root controls, preserving project dependencies, scripts, media and node IDs",()=>{
    const ws=fixture();const original=structuredClone(ws);const result=prepareSavedTanstackRuntimeCutover(ws,10);
    expect(ws).toEqual(original);expect(needsCanonicalRuntimeCutover(ws.nodes)).toBe(true);expect(needsCanonicalRuntimeCutover(result.nodes)).toBe(false);
    expect(result.nodes.some(n=>n.name==="wrangler.jsonc")).toBe(false);expect(result.activeFileId).toBe("vite.config.ts");
    expect(result.nodes.filter(n=>n.parentId!==null)).toEqual(ws.nodes.filter(n=>n.parentId!==null));
    expect(root(result,"pnpm-lock.yaml")).toEqual(root(ws,"pnpm-lock.yaml"));
    const pkg=JSON.parse(root(result,"package.json").content);expect(pkg.name).toBe("owner-application");expect(pkg.dependencies.pg).toBe("8.22.0");expect(pkg.scripts.custom).toBe("node tools/custom.js");
    expect(pkg.devDependencies["@types/node"]).toBe("20.19.37");expect(pkg.devDependencies.wrangler).toBeUndefined();expect(pkg.devDependencies["@cloudflare/vite-plugin"]).toBeUndefined();expect(pkg.scripts["cf-typegen"]).toBeUndefined();
  });
  it.each(["vite.config.ts","tsconfig.json","wrangler.jsonc"])("does not replace customized %s",name=>{
    const ws=fixture();root(ws,name).content+="\n// customized";
    expect(()=>prepareSavedTanstackRuntimeCutover(ws,10)).toThrow(CanonicalRuntimeCutoverError);
  });
  it("does not replace custom legacy dependency or runtime declaration",()=>{
    const ws=fixture();root(ws,"package.json").content=root(ws,"package.json").content.replace("4.156.1","4.156.2");
    expect(()=>prepareSavedTanstackRuntimeCutover(ws,10)).toThrow(CanonicalRuntimeCutoverError);
    const another=fixture();another.nodes.push(file("worker-configuration.d.ts","declare const custom: string;"));
    expect(()=>prepareSavedTanstackRuntimeCutover(another,10)).toThrow(CanonicalRuntimeCutoverError);
  });
  it("is not a fallback execution path for already canonical source",()=>{
    const ws=prepareSavedTanstackRuntimeCutover(fixture(),10);
    expect(()=>prepareSavedTanstackRuntimeCutover(ws,11)).toThrow(CanonicalRuntimeCutoverError);
  });
  it("renews the lock, checks the exact candidate, and creates one versioned save only after verification",async()=>{
    // Real workspace text/media validation is already exercised by the ordinary
    // bootstrap suite; use a text-only fixture for trusted artifact planning.
    const ws=fixture();ws.nodes=ws.nodes.filter(n=>n.id!=="photo.png");const s=setup(ws);
    await expect(bootstrapOwnedBuildProjectDependencyLock(s.input)).resolves.toMatchObject({source:{sourceVersion:5}});
    expect(s.read).toHaveBeenCalledWith("user_1","build_1");expect(s.execute).toHaveBeenCalledOnce();expect(s.verify).toHaveBeenCalledOnce();expect(s.write).toHaveBeenCalledOnce();
    const saved=s.write.mock.calls[0]![0];const candidate=s.verify.mock.calls[0]![0];
    expect(saved.workspace).toEqual(candidate.workspace);expect(saved.baseVersion).toBe(4);expect(candidate.sourceVersion).toBe(4);expect(candidate.actorKey).toBe("u:actor");
    expect(s.verify.mock.invocationCallOrder[0]).toBeLessThan(s.write.mock.invocationCallOrder[0]!);
    verifyProjectDependencies({projectId:"build_1",packageJson:root(saved.workspace,"package.json").content,lockfile:root(saved.workspace,"pnpm-lock.yaml").content,approval:root(saved.workspace,"zoebuild-dependency-approval.json").content,secret});
    expect(root(ws,"wrangler.jsonc").content).toBe(old["wrangler.jsonc"]);
  });
  it("refuses runtime cutover for a project not owned by the authenticated account",async()=>{
    const s=setup();
    const reader:BuildProjectReadPort={
      ...s.input.reader,
      getOwnedBuildProject:async()=>null,
    };
    await expect(
      bootstrapOwnedBuildProjectDependencyLock({...s.input,reader})
    ).resolves.toBeNull();
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.verify).not.toHaveBeenCalled();
    expect(s.write).not.toHaveBeenCalled();
  });
  it("does not persist a failed runtime verification",async()=>{
    const ws=fixture();ws.nodes=ws.nodes.filter(n=>n.id!=="photo.png");const s=setup(ws);s.verify.mockResolvedValue(false);
    await expect(bootstrapOwnedBuildProjectDependencyLock(s.input)).rejects.toThrow("did not pass trusted runtime verification");
    expect(s.write).not.toHaveBeenCalled();
  });
  it("refuses stale versions and customized config before a Runner operation",async()=>{
    const s=setup();await expect(bootstrapOwnedBuildProjectDependencyLock({...s.input,expectedSourceVersion:3})).rejects.toThrow();expect(s.execute).not.toHaveBeenCalled();expect(s.write).not.toHaveBeenCalled();
    const custom=fixture();root(custom,"vite.config.ts").content+="//custom";const t=setup(custom);await expect(bootstrapOwnedBuildProjectDependencyLock(t.input)).rejects.toThrow();expect(t.execute).not.toHaveBeenCalled();expect(t.write).not.toHaveBeenCalled();
  });
  it("does not replace a concurrent owner edit after verification",async()=>{
    const ws=fixture();ws.nodes=ws.nodes.filter(n=>n.id!=="photo.png");const s=setup(ws);
    s.write.mockRejectedValue(new BuildSourceConflictError({serverVersion:5,serverUpdatedAt:"2026-12-04T00:00:00Z",title:"Original"}));
    await expect(bootstrapOwnedBuildProjectDependencyLock(s.input)).rejects.toBeInstanceOf(BuildSourceConflictError);expect(s.write).toHaveBeenCalledOnce();
  });
});

describe("runtime cutover wiring",()=>{
  it("uses the existing authenticated CAS endpoint, trusted receipt, and independently checked managed writer",()=>{
    const route=readFileSync(new URL("../../app/api/build/projects/[buildProjectId]/dependency-lock/bootstrap/route.ts",import.meta.url),"utf8");
    expect(route.indexOf("enforceSameOriginPost(req)")).toBeLessThan(route.indexOf("if (options.approveCanonicalRuntimeCutover !== undefined)"));
    expect(route).not.toContain('process.env.NODE_ENV !== "development"');
    expect(route).toContain("loadCurrentBuildAccessSnapshot()");
    expect(route).toContain("requireRunnerActorKey(userId)");
    expect(route).toContain("createPrismaBuildProjectReader(prisma)");
    expect(route).toContain("options.approveCanonicalRuntimeCutover !== true");
    expect(route).toContain("expectedSourceVersion:options.baseVersion as number");
    expect(route).toContain("requireBrowserReceipt:true");
    expect(route).toContain('createPrismaBuildProjectSourceWriter(prisma, {}, "canonical-cutover")');
    expect(route).toContain('createRegisteredWorkerVerificationJob({workspace:candidate.workspace');
    expect(route).toContain('requireRuntimeReceipt:true');
    expect(route).toContain('return receipt.runtimeSmoke?.state === "passed"');
    const writer=readFileSync(new URL("./managedBinarySourceWriter.ts",import.meta.url),"utf8");
    expect(writer).toContain("prepareSavedTanstackRuntimeCutover(previousWorkspace,newPackage.updatedAt)");
    expect(writer).toContain("isDeepStrictEqual(ordinary(expected), ordinary(parsed))");
    expect(writer).toContain("isDeepStrictEqual(manifest(expected),newPackage)");
    const hook=readFileSync(new URL("../../components/builder/useSharedPreviewDependencyPreparation.ts",import.meta.url),"utf8");
    expect(hook).toContain("(!cutover || approvedCutover === key)");
    expect(hook).toContain('if (cutover) setApprovedCutover(key)');
  });
});
