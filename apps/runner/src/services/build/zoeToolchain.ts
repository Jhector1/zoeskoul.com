/** Runner policy only. No source, query or browser-supplied commands. */
export type ToolchainName = "vite" | "oj";
export type ToolchainOperation = "preview" | "build";
export const OJ_VERSION = "0.5.20";
export const OJ_BINARY_SHA256 = "39bd9c65e7651aac6dbc96c9c6f08687a178da8bb2f0fb526337ae7d0f973a07";
const oj = "/opt/zoebuild/oj";
export const ViteToolchainAdapter = {
  name:"vite",
  preview:["node","/workspace/node_modules/vite/bin/vite.js","dev","--host","127.0.0.1","--port","5173","--strictPort","--logLevel","warn","--base","/"],
  build:["pnpm","exec","vite","build"],
  hmrPath:"/",
} as const;
export const OrangeJuiceToolchainAdapter = {
  name:"oj", preview:[oj,"dev","--host=127.0.0.1","--port","5173"], build:[oj,"build"],
  hmrPath:"/@oj-start/hmr",
} as const;
export const adapters={vite:ViteToolchainAdapter,oj:OrangeJuiceToolchainAdapter};
export function toolchainPolicy(values:NodeJS.ProcessEnv) {
  function selection(value:string|undefined):ToolchainName {
    if(value===undefined)return "vite";
    if(value==="vite"||value==="oj")return value;
    throw Error("ZOEBUILD_TOOLCHAIN_INVALID");
  }
  const preview=selection(values.ZOEBUILD_PREVIEW_TOOLCHAIN);
  const build=selection(values.ZOEBUILD_BUILD_TOOLCHAIN);
  const ids=values.ZOEBUILD_OJ_PREVIEW_PROJECTS?.split(",")??[];
  if(ids.length>100||ids.some(id=>!/^[a-zA-Z0-9_-]{1,48}$/.test(id))||new Set(ids).size!==ids.length)
    throw Error("ZOEBUILD_TOOLCHAIN_CANARY_INVALID");
  return Object.freeze({preview,build,canaries:Object.freeze(ids)});
}
export const configuredToolchains = toolchainPolicy(process.env);
type Policy = typeof configuredToolchains;
export function resolveToolchain(operation:"build", projectId:string, policy?:Policy):typeof ViteToolchainAdapter;
export function resolveToolchain(operation:ToolchainOperation, projectId:string, policy?:Policy):typeof adapters[ToolchainName];
export function resolveToolchain(operation:ToolchainOperation, projectId:string, policy=configuredToolchains) {
  const name=operation==="preview"&&policy.canaries.includes(projectId)?"oj":policy[operation];
  // A matching directory layout alone does not certify hosted runtime compatibility.
  if(operation==="build"&&name==="oj")throw Error("ZOEBUILD_OJ_BUILD_ARTIFACT_UNSUPPORTED");
  return adapters[name];
}

export function requireToolchainImage(toolchain: ToolchainName, image: {
  Architecture?: string; Os?: string; Config?: { Labels?: Record<string,string>|null };
}) {
  if (toolchain==="oj" && (image.Architecture!=="amd64" || image.Os!=="linux" ||
      image.Config?.Labels?.["com.zoeskoul.runner.oj-sha256"]!==OJ_BINARY_SHA256))
    throw Error("ZOEBUILD_OJ_RUNTIME_UNAVAILABLE");
}

export function toolchainVersion(name: ToolchainName, files: readonly {path:string;content:string}[]) {
  if (name==="oj") return OJ_VERSION;
  try {
    const pkg=JSON.parse(files.find(f=>f.path==="package.json")?.content??"{}");
    const vite=pkg.devDependencies?.vite??pkg.dependencies?.vite;
    if(typeof vite==="string"&&/^\d+\.\d+\.\d+$/.test(vite))return vite;
  } catch { /* Invalid manifests are rejected by source validation. */ }
  return "lockfile";
}

/** Keep the compiler's operator and socket endpoints off both HTTP transports. */
export function assertPreviewToolchainPath(path:string, name:ToolchainName="vite") {
  if(name!=="oj")return;
  const decoded=decodeURIComponent(path.split("?",1)[0]!);
  if(/^\/(?:__oj[^/]*|__hmr_gate|\.oj-cache|@oj\/(?:env|typecheck|tanstack)|@oj-start\/hmr$)(?:\/|$)/i.test(decoded))
    throw Error("NATIVE_APPLICATION_REQUEST_DENIED");
}
