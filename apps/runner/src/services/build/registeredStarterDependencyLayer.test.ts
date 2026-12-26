import { describe, expect, it, vi } from "vitest";
import type { ProductionBuildJobRequestV1 } from "@zoeskoul/build-executor-contracts";
import { PROJECT_DEPENDENCY_APPROVAL_PATH, REGISTERED_FULLSTACK_MANIFEST, REGISTERED_FULLSTACK_LOCK } from "@zoeskoul/build-preparation";
import { registeredFullStackStartupLayer, registeredStarterDependencyLayer, mediaPreviewDependencyKey } from "./registeredStarterDependencyLayer.js";
import { registeredStarterLockIdentity } from "./executeDependencyLockBootstrap.js";

vi.mock("../../lib/env.js", async importOriginal => {
  const actual = await importOriginal<typeof import("../../lib/env.js")>();
  return {...actual,env:{...actual.env,workspaceFilesystemPolicy:"shared-group-v1"}};
});
// Exact public registry fixture; no extra Runner workspace dependency.
const starterFiles = [
  {
    "path": "package.json",
    "content": "{\n  \"name\": \"zoebuild-tanstack-reference\",\n  \"private\": true,\n  \"version\": \"0.0.0\",\n  \"type\": \"module\",\n  \"packageManager\": \"pnpm@10.33.0\",\n  \"scripts\": {\n    \"dev\": \"vite dev --host 0.0.0.0 --port 5173 --strictPort\",\n    \"build\": \"vite build && tsc --noEmit\",\n    \"preview\": \"vite preview --host 0.0.0.0\",\n    \"typecheck\": \"tsc --noEmit\"\n  },\n  \"dependencies\": {\n    \"@tanstack/react-router\": \"1.170.46\",\n    \"@tanstack/react-start\": \"1.169.4\",\n    \"react\": \"19.2.3\",\n    \"react-dom\": \"19.2.3\"\n  },\n  \"devDependencies\": {\n    \"@types/node\": \"20.19.37\",\n    \"@types/react\": \"19.2.14\",\n    \"@types/react-dom\": \"19.2.3\",\n    \"@vitejs/plugin-react\": \"6.0.4\",\n    \"typescript\": \"6.0.3\",\n    \"vite\": \"8.1.5\"\n  }\n}\n"
  },
  {
    "path": "vite.config.ts",
    "content": "import { defineConfig } from \"vite\";\nimport { tanstackStart } from \"@tanstack/react-start/plugin/vite\";\nimport react from \"@vitejs/plugin-react\";\n\n// Vite config executes in Node, but generated TS types intentionally include only\n// vite/client. Declare these server-side preview flags locally; no runtime shim.\ndeclare const process: {\n  readonly env: {\n    readonly ZOEBUILD_PREVIEW_HMR_ENABLED?: string;\n  };\n};\n\nexport default defineConfig({\n  plugins: [\n    tanstackStart(),\n    react(),\n  ],\n  server: {\n    host: \"0.0.0.0\",\n    port: 5173,\n    strictPort: true,\n    // Current ZoeBuild iframe proxy cannot expose a Vite HMR WebSocket.\n    // Source changes are tracked through the authenticated runner sync.\n    // HMR stays off for immutable previews and ordinary projects. Only the\n    // Runner may inject this flag for a development lease AFTER a trusted\n    // WebSocket gateway is implemented and authenticated.\n    hmr: process.env.ZOEBUILD_PREVIEW_HMR_ENABLED === \"true\",\n  },\n});\n"
  },
  {
    "path": "tsconfig.json",
    "content": "{\n  \"compilerOptions\": {\n    \"target\": \"ES2022\",\n    \"lib\": [\n      \"ES2022\",\n      \"DOM\",\n      \"DOM.Iterable\"\n    ],\n    \"module\": \"ESNext\",\n    \"moduleResolution\": \"Bundler\",\n    \"jsx\": \"react-jsx\",\n    \"strict\": true,\n    \"noEmit\": true,\n    \"skipLibCheck\": true,\n    \"esModuleInterop\": true,\n    \"allowSyntheticDefaultImports\": true,\n    \"resolveJsonModule\": true,\n    \"isolatedModules\": true,\n    \"types\": [\n      \"vite/client\",\n      \"node\"\n    ]\n  },\n  \"include\": [\n    \"src/**/*.ts\",\n    \"src/**/*.tsx\",\n    \"vite.config.ts\"\n  ]\n}\n"
  },
  {
    "path": "src/router.tsx",
    "content": "import { createRouter } from \"@tanstack/react-router\";\nimport { routeTree } from \"./routeTree.gen\";\n\n// New router instance per SSR request. Never share mutable request state.\nexport function getRouter() {\n  return createRouter({ routeTree, scrollRestoration: true });\n}\n\ndeclare module \"@tanstack/react-router\" {\n  interface Register {\n    router: ReturnType<typeof getRouter>;\n  }\n}\n"
  }
];
const lock = "lockfileVersion: '9.0'\n";
const image = {runtimeImageId:`sha256:${"a".repeat(64)}`};
function request(): ProductionBuildJobRequestV1 {
  return {protocolVersion:1,operation:"production-build",buildProjectId:"project-a",sourceVersion:2,
    stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",
    files:[...starterFiles,
      {path:"pnpm-lock.yaml",content:lock}, {path:PROJECT_DEPENDENCY_APPROVAL_PATH,content:"project-specific-approval"}]};
}
describe("FAST14B2 registry-only dependency layer identity",()=>{
  it("uses only registry manifest and exact trusted lock; preserves one key across projects",async()=>{
    const read=vi.fn(async (_root:string,_key:string)=>lock);
    const a=request();
    const first=await registeredStarterDependencyLayer(a,image,read);
    expect(first?.files).toEqual([a.files.find(f=>f.path==="package.json"),{path:"pnpm-lock.yaml",content:lock}]);
    expect(read.mock.calls[0]?.[1]).toBe(registeredStarterLockIdentity(first!.files.slice(0,1),image.runtimeImageId));
    const second=await registeredStarterDependencyLayer({...a,buildProjectId:"project-b",sourceVersion:42,
      files:a.files.map(f=>f.path.startsWith("src/")||f.path===PROJECT_DEPENDENCY_APPROVAL_PATH?{...f,content:"different private content"}:f)},image,read);
    expect(second).toEqual(first);
    expect((await registeredStarterDependencyLayer(a,{runtimeImageId:`sha256:${"b".repeat(64)}`},read))?.key).not.toBe(first?.key);
  });
  it("fails closed without a matching trusted lock",async()=>{
    for(const value of [null,"different lock"]){
      expect(await registeredStarterDependencyLayer(request(),image,async()=>value)).toBeNull();
    }
    expect(await registeredStarterDependencyLayer(request(),{runtimeImageId:"mutable:tag"},async()=>lock)).toBeNull();
  });
  it.each(["package.json","vite.config.ts","tsconfig.json"])("keeps modified %s private",async pathname=>{
    const a=request();const read=vi.fn(async()=>lock);
    expect(await registeredStarterDependencyLayer({...a,files:a.files.map(f=>f.path===pathname?{...f,content:f.content+"\n"}:f)},image,read)).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });
  it.each([".npmrc","src/.pnpmfile.cjs","src/package.json","private.txt","pnpm-lock.yaml"])("rejects added %s",async pathname=>{
    const a=request();expect(await registeredStarterDependencyLayer({...a,files:[...a.files,{path:pathname,content:"x"}]},image,async()=>lock)).toBeNull();
  });
});

describe("GEN12G3 exact full-stack release profile",()=>{
  const full=()=>({...request(),files:[...request().files.map(f=>f.path==="package.json"?{...f,content:REGISTERED_FULLSTACK_MANIFEST}:f.path==="pnpm-lock.yaml"?{...f,content:REGISTERED_FULLSTACK_LOCK}:f.path==="tsconfig.json"?{...f,content:"private compiler config"}:f),{path:"prisma.config.ts",content:"private config"},{path:"prisma/schema.prisma",content:"private schema"},{path:"prisma/migrations/0001/migration.sql",content:"private SQL"}]});
  it("allows media to look up the verified startup key without becoming a shared publisher",async()=>{
    const media={path:"public/hero.png",encoding:"base64" as const,mimeType:"image/png" as const,data:"AQ==",sizeBytes:1,checksum:"sha256:"+"c".repeat(64)};
    const req={...full(),binaryFiles:[media]};
    const warm=registeredFullStackStartupLayer(image.runtimeImageId);
    expect(warm).not.toBeNull();
    expect(await mediaPreviewDependencyKey(req,image)).toBe(warm!.key);
    expect(await registeredStarterDependencyLayer(req,image)).toBeNull();
    for(const path of ["src/hero.png","public/../hero.png","public/node_modules/icon.png"])
      expect(await mediaPreviewDependencyKey({...req,binaryFiles:[{...media,path}]},image)).toBeNull();
    expect(await mediaPreviewDependencyKey({...req,files:req.files.map(f=>f.path==="pnpm-lock.yaml"?{...f,content:"changed"}:f)},image)).toBeNull();
  });
  it("derives the exact same immutable key before any customer exists",async()=>{
    const selected=await registeredStarterDependencyLayer(full(),image,async()=>null);
    expect(registeredFullStackStartupLayer(image.runtimeImageId)).toEqual(selected);
    expect(registeredFullStackStartupLayer("mutable:tag")).toBeNull();
  });
  it("selects only the release-owned manifest and lock without resolving again",async()=>{
    const read=vi.fn(async()=>null);const req=full();const selected=await registeredStarterDependencyLayer(req,image,read);
    expect(selected?.files).toEqual([{path:"package.json",content:REGISTERED_FULLSTACK_MANIFEST},{path:"pnpm-lock.yaml",content:REGISTERED_FULLSTACK_LOCK}]);expect(read).not.toHaveBeenCalled();
    expect(await registeredStarterDependencyLayer({...req,buildProjectId:"another",sourceVersion:10,files:req.files.map(f=>f.path.startsWith("prisma/")?{...f,content:"another private schema"}:f)},image,read)).toEqual(selected);
    expect((await registeredStarterDependencyLayer(req,{runtimeImageId:`sha256:${"b".repeat(64)}`},read))?.key).not.toBe(selected?.key);
  });
  it.each(["package.json","pnpm-lock.yaml"])("denies a changed %s",async path=>{
    const req=full();expect(await registeredStarterDependencyLayer({...req,files:req.files.map(f=>f.path===path?{...f,content:f.content+"\n"}:f)},image,async()=>REGISTERED_FULLSTACK_LOCK)).toBeNull();
  });
  it.each([".npmrc","prisma/.pnpmfile.cjs","prisma/package.json","src/../hidden.ts","custom.json","pnpm-workspace.yaml"])("denies unknown input %s",async path=>{
    const req=full();expect(await registeredStarterDependencyLayer({...req,files:[...req.files,{path,content:"x"}]},image,async()=>REGISTERED_FULLSTACK_LOCK)).toBeNull();
  });
});
