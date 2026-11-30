/** Read-only release configuration inventory. These are flag gates, NOT feature health.
 * Never serialize arbitrary environment values or request-selected keys. */
export type FlagService = "zoebuild" | "runner" | "browser-build" | "preview-container" | "image-build" | "workflow" | "deployment";
export type FlagConfiguration = "enabled" | "disabled" | "unset" | "invalid" | "configured" | "unobserved";
export type FlagGate = "enabled" | "disabled" | "blocked" | "scoped" | "unknown";
export type FlagDefinition = Readonly<{service: FlagService; name: string; encoding: "true" | "one" | "bool" | "publish" | "scope" | "required" | "manual" | "yes"; release: "on" | "off" | "review"; note: string; scope: "any" | "development" | "production" | "nonproduction" | "test"; defaultEnabled: boolean}>;
export const releaseFeatureFlags: readonly FlagDefinition[] = [
  {"service":"zoebuild","name":"ZOEBUILD_PREVIEW_AUTHORITY_ENABLED","encoding":"true","release":"on","note":"Native preview baseline; authorization and runtime acceptance are separate.","scope":"any","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_DEVELOPMENT_PREVIEW_WEB_ENABLED","encoding":"true","release":"on","note":"Native preview baseline; authorization and runtime acceptance are separate.","scope":"any","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_DEVELOPMENT_PREVIEW_START_ENABLED","encoding":"true","release":"on","note":"Native preview baseline; authorization and runtime acceptance are separate.","scope":"any","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_DEVELOPMENT_PREVIEW_UPDATE_ENABLED","encoding":"true","release":"on","note":"Native preview baseline; authorization and runtime acceptance are separate.","scope":"any","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_DEVELOPMENT_PREVIEW_BROWSER_READ_ENABLED","encoding":"true","release":"on","note":"Native preview baseline; authorization and runtime acceptance are separate.","scope":"any","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_DEVELOPMENT_PREVIEW_DURABLE_GRANT_ENABLED","encoding":"true","release":"on","note":"Native preview baseline; authorization and runtime acceptance are separate.","scope":"any","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_DEVELOPMENT_PREVIEW_STABLE_READ_ENABLED","encoding":"true","release":"on","note":"Native preview baseline; authorization and runtime acceptance are separate.","scope":"any","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_DEVELOPMENT_PREVIEW_HMR_TICKET_ENABLED","encoding":"true","release":"on","note":"Native preview baseline; authorization and runtime acceptance are separate.","scope":"any","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_NATIVE_IFRAME_HMR_ENABLED","encoding":"true","release":"on","note":"Native preview baseline; authorization and runtime acceptance are separate.","scope":"any","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_DETACHED_MEDIA_AUTHORITY_ENABLED","encoding":"true","release":"on","note":"Native preview baseline; authorization and runtime acceptance are separate.","scope":"any","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_DETACHED_MEDIA_PREVIEW_START_ENABLED","encoding":"true","release":"on","note":"Native preview baseline; authorization and runtime acceptance are separate.","scope":"any","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_DETACHED_MEDIA_PREVIEW_UPDATE_ENABLED","encoding":"true","release":"on","note":"Native preview baseline; authorization and runtime acceptance are separate.","scope":"any","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_DETACHED_MEDIA_WORKER_ENABLED","encoding":"true","release":"on","note":"Native preview baseline; authorization and runtime acceptance are separate.","scope":"any","defaultEnabled":false},
  {"service":"runner","name":"ZOEBUILD_TANSTACK_PREVIEW_START_ENABLED","encoding":"true","release":"on","note":"Dedicated ZoeBuild pool; acceptance still required.","scope":"any","defaultEnabled":false},
  {"service":"runner","name":"ZOEBUILD_DEVELOPMENT_PREVIEW_START_ENABLED","encoding":"true","release":"on","note":"Dedicated ZoeBuild pool; acceptance still required.","scope":"any","defaultEnabled":false},
  {"service":"runner","name":"ZOEBUILD_DEVELOPMENT_PREVIEW_UPDATE_ENABLED","encoding":"true","release":"on","note":"Dedicated ZoeBuild pool; acceptance still required.","scope":"any","defaultEnabled":false},
  {"service":"runner","name":"ZOEBUILD_DEVELOPMENT_PREVIEW_READ_ENABLED","encoding":"true","release":"on","note":"Dedicated ZoeBuild pool; acceptance still required.","scope":"any","defaultEnabled":false},
  {"service":"runner","name":"ZOEBUILD_DEVELOPMENT_HMR_GATEWAY_ENABLED","encoding":"true","release":"on","note":"Dedicated ZoeBuild pool; acceptance still required.","scope":"any","defaultEnabled":false},
  {"service":"runner","name":"ZOEBUILD_DEVELOPMENT_PREVIEW_HMR_ENABLED","encoding":"true","release":"on","note":"Dedicated ZoeBuild pool; acceptance still required.","scope":"any","defaultEnabled":false},
  {"service":"runner","name":"ZOEBUILD_DEVELOPMENT_PREVIEW_BINARY_HMR_ENABLED","encoding":"true","release":"on","note":"Dedicated ZoeBuild pool; acceptance still required.","scope":"any","defaultEnabled":false},
  {"service":"runner","name":"ZOEBUILD_DETACHED_MEDIA_AUTHORITY_ENABLED","encoding":"true","release":"on","note":"Dedicated ZoeBuild pool; acceptance still required.","scope":"any","defaultEnabled":false},
  {"service":"runner","name":"ZOEBUILD_DETACHED_MEDIA_PREVIEW_START_ENABLED","encoding":"true","release":"on","note":"Dedicated ZoeBuild pool; acceptance still required.","scope":"any","defaultEnabled":false},
  {"service":"runner","name":"ZOEBUILD_DETACHED_MEDIA_PREVIEW_UPDATE_ENABLED","encoding":"true","release":"on","note":"Dedicated ZoeBuild pool; acceptance still required.","scope":"any","defaultEnabled":false},
  {"service":"runner","name":"ZOEBUILD_DETACHED_MEDIA_WORKER_ENABLED","encoding":"true","release":"on","note":"Dedicated ZoeBuild pool; acceptance still required.","scope":"any","defaultEnabled":false},
  {"service":"runner","name":"ZOEBUILD_NATIVE_IFRAME_HMR_VERIFIED","encoding":"true","release":"on","note":"Operator assertion; this is not a measured HMR result.","scope":"any","defaultEnabled":false},
  {"service":"runner","name":"ZOEBUILD_PREVIEW_MANAGED_ADMISSION_ENABLED","encoding":"true","release":"review","note":"Requires separately mounted admission marker; flag alone cannot prove admission open.","scope":"any","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_GENERAL_WORKER_VERIFICATION","encoding":"one","release":"on","note":"Worker verification requires independently accepted runtime and permissions.","scope":"any","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_DEVELOPMENT_APPLICATION_RPC_ENABLED","encoding":"true","release":"off","note":"Not accepted for production; do not enable with native HMR.","scope":"any","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_DEVELOPMENT_APPLICATION_POST_ENABLED","encoding":"true","release":"off","note":"Not accepted for production; do not enable with native HMR.","scope":"any","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_PROJECT_THUMBNAILS_ENABLED","encoding":"true","release":"review","note":"Known live thumbnail capture failure; renderer acceptance pending.","scope":"any","defaultEnabled":false},
  {"service":"runner","name":"ZOEBUILD_GENERAL_WORKER_VERIFICATION","encoding":"one","release":"on","note":"Worker verification requires independently accepted runtime and permissions.","scope":"any","defaultEnabled":false},
  {"service":"runner","name":"ZOEBUILD_DEVELOPMENT_APPLICATION_RPC_ENABLED","encoding":"true","release":"off","note":"Not accepted for production; do not enable with native HMR.","scope":"any","defaultEnabled":false},
  {"service":"runner","name":"ZOEBUILD_DEVELOPMENT_APPLICATION_POST_ENABLED","encoding":"true","release":"off","note":"Not accepted for production; do not enable with native HMR.","scope":"any","defaultEnabled":false},
  {"service":"runner","name":"ZOEBUILD_PROJECT_THUMBNAILS_ENABLED","encoding":"true","release":"review","note":"Known live thumbnail capture failure; renderer acceptance pending.","scope":"any","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_MANAGED_R2_READS","encoding":"one","release":"on","note":"Requires configured private storage and current verified manifests.","scope":"any","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_MANAGED_R2_WRITES","encoding":"one","release":"review","note":"Production general write policy needs acceptance; local catalog lane is not a production policy.","scope":"any","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_MANAGED_R2_GENERAL_WRITES","encoding":"one","release":"review","note":"Production general write policy needs acceptance; local catalog lane is not a production policy.","scope":"any","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_MEDIA_PILOT_ENABLED","encoding":"one","release":"off","note":"Local development pilot; provider, owner and billing guards remain mandatory.","scope":"development","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_VIDEO_PILOT_ENABLED","encoding":"one","release":"off","note":"Local development pilot; provider, owner and billing guards remain mandatory.","scope":"development","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_MEDIA_PREVIEW_REFERENCES_ENABLED","encoding":"one","release":"off","note":"Local development pilot; provider, owner and billing guards remain mandatory.","scope":"development","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_MEDIA_IMAGE_REFERENCE_PLACEMENT_ENABLED","encoding":"one","release":"off","note":"Local development pilot; provider, owner and billing guards remain mandatory.","scope":"development","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_MEDIA_VIDEO_PLACEMENT_ENABLED","encoding":"one","release":"off","note":"Local development pilot; provider, owner and billing guards remain mandatory.","scope":"development","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_MEDIA_OPTIMIZATION_PILOT","encoding":"one","release":"off","note":"Local Darwin optimization pilot; exact owner and provider guard apply.","scope":"nonproduction","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_HOSTED_FENCED_DEV","encoding":"one","release":"off","note":"Development-only publishing lane.","scope":"development","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_HOSTED_PUBLISH_DEV","encoding":"one","release":"off","note":"Development-only publishing lane.","scope":"development","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_HOSTED_HOSTNAMES_ENABLED","encoding":"one","release":"off","note":"Development-only publishing lane.","scope":"development","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_HOSTED_DATABASE_ROUTES_ENABLED","encoding":"one","release":"off","note":"Development-only publishing lane.","scope":"development","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_PRIVATE_PUBLISH_AUTOMATION","encoding":"one","release":"off","note":"Development-only publishing lane.","scope":"development","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_MANAGED_R2_CATALOG_PROJECT_ID","encoding":"scope","release":"off","note":"Scoped local catalog; identifier values deliberately withheld.","scope":"nonproduction","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_MANAGED_R2_CATALOG_OWNER_ID","encoding":"scope","release":"off","note":"Scoped local catalog; identifier values deliberately withheld.","scope":"nonproduction","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_MANAGED_R2_PILOT_PROJECT_ID","encoding":"scope","release":"off","note":"Disposable rehearsal; separate database and marker checks apply.","scope":"nonproduction","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_MEDIA_PILOT_OWNER_ID","encoding":"scope","release":"off","note":"Local owner/project-scoped rollout; values withheld.","scope":"development","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_PRIVATE_PUBLISH_PILOT","encoding":"scope","release":"off","note":"Local owner/project-scoped rollout; values withheld.","scope":"development","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_PRIVATE_PUBLISH_PILOT_OWNER","encoding":"scope","release":"off","note":"Local owner/project-scoped rollout; values withheld.","scope":"development","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_PRIVATE_PUBLISH_AUTOMATION_PROJECT","encoding":"scope","release":"off","note":"Local owner/project-scoped rollout; values withheld.","scope":"development","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_HOSTED_PUBLISH_DEV_OWNER","encoding":"scope","release":"off","note":"Local owner/project-scoped rollout; values withheld.","scope":"development","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_HOSTED_PUBLISH_DEV_PROJECTS","encoding":"scope","release":"off","note":"Local owner/project-scoped rollout; values withheld.","scope":"development","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_HOSTED_FENCED_DEV_PROJECT","encoding":"scope","release":"off","note":"Local owner/project-scoped rollout; values withheld.","scope":"development","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_HOSTED_FENCED_PRODUCTION","encoding":"one","release":"review","note":"Single explicitly selected owner and project; not general production publishing.","scope":"production","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY","encoding":"one","release":"review","note":"Operator assertion; independently verify HTTPS.","scope":"production","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_HOSTED_PRODUCTION_OWNER","encoding":"scope","release":"review","note":"Production fenced scope; values withheld.","scope":"production","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_HOSTED_PRODUCTION_PROJECT","encoding":"scope","release":"review","note":"Production fenced scope; values withheld.","scope":"production","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_PUBLISH_ENABLED","encoding":"publish","release":"off","note":"Existing Compose forces false; development default is on when unset.","scope":"any","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_SHOPIFY_OAUTH_ROUTES_ENABLED","encoding":"true","release":"off","note":"OAuth requires credentials; executable Shopify runtime is not production accepted.","scope":"any","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_SHOPIFY_LIVE_CONNECT_ENABLED","encoding":"true","release":"off","note":"OAuth requires credentials; executable Shopify runtime is not production accepted.","scope":"any","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_SHOPIFY_ACCEPTANCE_RUNTIME_GATE","encoding":"scope","release":"off","note":"Test-only executable runtime; token never returned.","scope":"test","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_AI_CREDITS_ENFORCEMENT","encoding":"required","release":"review","note":"Production billing requires reviewed model and operational evidence; do not activate or offer public unmetered AI without acceptance.","scope":"any","defaultEnabled":false},
  {"service":"zoebuild","name":"ZOEBUILD_AI_ROUTING_MODE","encoding":"manual","release":"review","note":"Enabled means manual routing; disabled means automatic routing.","scope":"any","defaultEnabled":false},
  {"service":"runner","name":"ZOEBUILD_DEPENDENCY_VERITY_PUBLISH_ENABLED","encoding":"one","release":"review","note":"Depends on verified Linux filesystem support.","scope":"any","defaultEnabled":false},
  {"service":"runner","name":"RUNNER_DISABLE_NETWORK","encoding":"bool","release":"on","note":"Sandbox network denial; effective default true.","scope":"any","defaultEnabled":true},
  {"service":"runner","name":"RUNNER_WORKSPACE_OWNERSHIP_REPAIR_ENABLED","encoding":"bool","release":"off","note":"Do not change isolated pool policy during monitoring rollout.","scope":"any","defaultEnabled":false},
  {"service":"runner","name":"RUNNER_WORKSPACE_FILE_API_ENABLED","encoding":"bool","release":"off","note":"Do not change isolated pool policy during monitoring rollout.","scope":"any","defaultEnabled":false},
  {"service":"runner","name":"ZOEBUILD_U18_PRIVATE_RUNTIME","encoding":"scope","release":"off","note":"Exact operator-only Worker verification scope; values withheld.","scope":"any","defaultEnabled":false},
  {"service":"runner","name":"ZOEBUILD_U18_REFERENCE_RUNTIME","encoding":"scope","release":"off","note":"Exact operator-only Worker verification scope; values withheld.","scope":"any","defaultEnabled":false},
  {"service":"browser-build","name":"NEXT_PUBLIC_ZOEBUILD_DEVELOPMENT_PREVIEW_STABLE_URL_ENABLED","encoding":"true","release":"on","note":"Build receipt (production) or server setting (development); actual browser not checked.","scope":"any","defaultEnabled":false},
  {"service":"browser-build","name":"NEXT_PUBLIC_ZOEBUILD_NATIVE_IFRAME_HMR_ENABLED","encoding":"true","release":"on","note":"Build receipt (production) or server setting (development); actual browser not checked.","scope":"any","defaultEnabled":false},
  {"service":"browser-build","name":"NEXT_PUBLIC_ZOEBUILD_DEVELOPMENT_HMR_LOCAL_HTTP_ENABLED","encoding":"true","release":"off","note":"Keep local HTTP and unaccepted RPC off in production.","scope":"any","defaultEnabled":false},
  {"service":"browser-build","name":"NEXT_PUBLIC_ZOEBUILD_DEVELOPMENT_APPLICATION_RPC_ENABLED","encoding":"true","release":"off","note":"Keep local HTTP and unaccepted RPC off in production.","scope":"any","defaultEnabled":false},
  {"service":"browser-build","name":"NEXT_PUBLIC_ZOEBUILD_PROJECT_THUMBNAILS_ENABLED","encoding":"true","release":"review","note":"Compiled public setting; renderer acceptance pending.","scope":"any","defaultEnabled":false},
  {"service":"browser-build","name":"NEXT_PUBLIC_ZOEBUILD_DEVELOPMENT_PREVIEW_EDITOR_ENABLED","encoding":"true","release":"review","note":"Compatibility build setting; no active source consumer in capture.","scope":"any","defaultEnabled":false},
  {"service":"preview-container","name":"ZOEBUILD_PREVIEW_HMR_ENABLED","encoding":"true","release":"review","note":"Per-lease injected Vite environment; not the Runner process flag.","scope":"any","defaultEnabled":false},
  {"service":"image-build","name":"ZOEBUILD_BUILD_NATIVE_HMR","encoding":"true","release":"on","note":"Native-HMR image build argument; observed from read-only build receipt in production.","scope":"any","defaultEnabled":false},
  {"service":"workflow","name":"ZOEBUILD_AI_RESULT_RETENTION_ENABLED","encoding":"true","release":"review","note":"GitHub repository variable, not application runtime environment.","scope":"any","defaultEnabled":false},
  {"service":"deployment","name":"ZOEBUILD_ENABLED","encoding":"true","release":"review","note":"Runner migration operator switch, not application runtime environment.","scope":"any","defaultEnabled":false},
  {"service":"deployment","name":"ZOEBUILD_WEB_HOST_DB_AUTH_CONFIRMED","encoding":"yes","release":"review","note":"Operator confirmation; never infer from a successful application response.","scope":"any","defaultEnabled":false},
  {"service":"deployment","name":"ZOEBUILD_EDGE_CLIENT_IP_CHAIN_CONFIRMED","encoding":"yes","release":"review","note":"Operator confirmation; never infer from a successful application response.","scope":"any","defaultEnabled":false},
  {"service":"deployment","name":"ZOEBUILD_CADDY_INGRESS_INSTALLED_CONFIRMED","encoding":"yes","release":"review","note":"Operator confirmation; never infer from a successful application response.","scope":"any","defaultEnabled":false},
];
export type FlagObservation = Readonly<{name: string; configuration: FlagConfiguration; gate: FlagGate}>;
export type FlagSnapshot = Readonly<{service: FlagService; observedAt: number; flags: readonly FlagObservation[]}>;
export type FlagRow = FlagDefinition & FlagObservation & Readonly<{observedAt: number | null}>;
const configs = new Set<unknown>(["enabled", "disabled", "unset", "invalid", "configured", "unobserved"]);
const gates = new Set<unknown>(["enabled", "disabled", "blocked", "scoped", "unknown"]);
type Env = Readonly<Record<string, string | undefined>>;
const observedServices = new Set<FlagService>(["zoebuild", "runner", "browser-build", "image-build"]);
function permitted(scope: FlagDefinition["scope"], mode: string | undefined): boolean {
  return scope === "any" || (scope === "nonproduction" ? mode === "development" || mode === "test" : scope === mode);
}
export function classifyReleaseFlag(def: FlagDefinition, value: string | undefined, mode: string | undefined): FlagObservation {
  const name = def.name;
  let configuration: FlagConfiguration = "invalid";
  let enabled = false;
  if (value === undefined || value === "" || (def.encoding === "publish" && !value.trim())) {
    configuration = "unset";
    enabled = def.defaultEnabled || (def.encoding === "publish" && mode === "development");
  } else if (def.encoding === "scope") {
    configuration = "configured";
    enabled = true;
  } else {
    let on: readonly string[] = [], off: readonly string[] = [];
    let checked = value;
    switch (def.encoding) {
      case "true": on = ["true"]; off = ["false"]; break;
      case "one": on = ["1"]; off = ["0", "false"]; break;
      case "bool": on = ["true", "1"]; off = ["false", "0"]; break;
      case "publish": checked = value.trim().toLowerCase(); on = ["1", "true", "yes", "on"]; off = ["0", "false", "no", "off"]; break;
      case "required": on = ["required"]; off = ["off", "false", "0"]; break;
      case "manual": checked = value.trim().toLowerCase(); on = ["manual"]; off = ["auto"]; break;
      case "yes": on = ["yes"]; off = ["no"]; checked = value.toLowerCase(); break;
    }
    if (on.includes(checked)) { configuration = "enabled"; enabled = true; }
    else if (off.includes(checked)) configuration = "disabled";
  }
  return {name, configuration, gate: enabled ? !permitted(def.scope, mode) ? "blocked" : def.encoding === "scope" ? "scoped" : "enabled" : "disabled"};
}
export function observeReleaseFlags(service: FlagService, env: Env, mode: string | undefined, now = Date.now()): FlagSnapshot {
  if (!observedServices.has(service)) throw new Error("Unobservable flag service");
  return {service, observedAt: now, flags: releaseFeatureFlags.filter(def => def.service === service).map(def => classifyReleaseFlag(def, env[def.name], mode))};
}
function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
/** Receiver owns the allowlist and only copies validated enums. Unknown fields and
 * unexpected flags are never returned to an administrator. Mixed releases fail closed. */
export function validateFlagSnapshot(service: FlagService, raw: unknown, now = Date.now()): FlagSnapshot | null {
  const report = object(raw);
  const names = releaseFeatureFlags.filter(def => def.service === service).map(def => def.name);
  if (!observedServices.has(service) || !report || report.service !== service ||
      typeof report.observedAt !== "number" || !Number.isSafeInteger(report.observedAt) ||
      report.observedAt < now - 60_000 || report.observedAt > now + 10_000 ||
      !Array.isArray(report.flags) || report.flags.length !== names.length) return null;
  const found = new Map<string, FlagObservation>();
  for (const value of report.flags) {
    const flag = object(value);
    if (!flag || typeof flag.name !== "string" || !names.includes(flag.name) || found.has(flag.name) ||
        !configs.has(flag.configuration) || !gates.has(flag.gate)) return null;
    found.set(flag.name, {name: flag.name, configuration: flag.configuration as FlagConfiguration, gate: flag.gate as FlagGate});
  }
  return {service, observedAt: report.observedAt, flags: names.map(name => found.get(name)!)};
}
export function projectReleaseFlags(raw: unknown, now = Date.now()): FlagRow[] {
  const envelope = object(raw);
  const snapshots = new Map<FlagService, FlagSnapshot>();
  for (const service of observedServices) {
    const valid = validateFlagSnapshot(service, envelope?.[service], now);
    if (valid) snapshots.set(service, valid);
  }
  return releaseFeatureFlags.map(def => {
    const snapshot = snapshots.get(def.service);
    const flag = snapshot?.flags.find(item => item.name === def.name);
    return {...def, configuration: flag?.configuration ?? "unobserved", gate: flag?.gate ?? "unknown", observedAt: snapshot?.observedAt ?? null};
  });
}
