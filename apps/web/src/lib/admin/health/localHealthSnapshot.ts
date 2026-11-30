export type HealthScope = "platform" | "zoebuild" | "zoelearning";
export type CheckStatus = "pass" | "partial" | "warning" | "fail" | "not-checked" | "unavailable";
type Check = { label: string; status: CheckStatus; detail: string };
const readinessCatalog = {
  platform: [
    ["Database", "Authenticated query, migrations and revision persistence"],
    ["Host resources", "CPU, memory, disk, uptime and Docker availability"],
    ["Authentication", "Session authority and service credentials"],
    ["Network and ingress", "Service routing, TLS and required connectivity"],
  ],
  zoebuild: [
    ["Runner", "Expected image, execution pool and authenticated health"],
    ["Preview authority", "Authenticated saved-source roundtrip"],
    ["Preview startup", "Disposable project startup and document response"],
    ["Live HMR", "WebSocket connection and revision update"],
    ["Worker verification", "Environment profile and isolated build/runtime receipt"],
    ["AI editing", "Provider, entitlement and billing readiness"],
    ["Media and hosting", "Asset storage, thumbnail and publishing gateway"],
  ],
  zoelearning: [
    ["Learning Runner", "Expected execution pool and authenticated health"],
    ["Linux workspace", "Isolated workspace start, stop and resume"],
    ["Terminal and execution", "Terminal connectivity and execution result"],
    ["Persistence", "Disposable workspace filesystem survives restart"],
    ["Learning services", "Curriculum, progress and admin-lab readiness"],
  ],
} as const satisfies Record<HealthScope, readonly (readonly [string, string])[]>;

const stages = new Set(["dependency_authorization", "saved_source_authority", "runtime_identity", "lease_admission", "capacity", "driver_validation", "recovery_journal", "workspace", "dependencies", "container", "readiness", "saved_source_recheck"]);
const categories = new Set(["source_hmr_incompatible", "source_authority_rejected", "runtime_identity_failed", "lease_or_reattachment", "capacity_rejected", "driver_validation_failed", "recovery_journal_failed", "workspace_failed", "dependencies_failed", "container_failed", "readiness_failed", "startup_failed", "RUNNER_DISK_LOW", "RUNNER_WORKSPACE_STORAGE_LIMIT"]);
const freshMs = 180_000;
function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function number(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
export function isHealthScope(value: unknown): value is HealthScope {
  return value === "platform" || value === "zoebuild" || value === "zoelearning";
}
function unknownChecks(scope: HealthScope): Check[] {
  return readinessCatalog[scope].map(([label, requirement]) => ({ label, status: "not-checked", detail: requirement + ". No current observation." }));
}
// Shared projection helper: policy specifies the expected boolean, observation
// supplies the actual value. Missing or malformed values never become a pass.
function expectedBoolean(label: string, observed: unknown, expected = true): Check {
  if (typeof observed !== "boolean") return { label, status: "not-checked", detail: "Effective setting not observed." };
  return { label, status: observed === expected ? "pass" : "fail",
    detail: `Expected ${expected ? "enabled" : "disabled"}; observed ${observed ? "enabled" : "disabled"}. Configuration check only.` };
}
const buildFlagProfile = [
  ["startup", "TanStack startup gate"],
  ["developmentStart", "Development startup gate"],
  ["developmentRead", "Development read gate"],
  ["developmentUpdate", "Development update gate"],
  ["previewHmr", "Preview HMR gate"],
  ["hmrGateway", "HMR gateway gate"],
  ["binaryHmr", "Binary HMR gate"],
  ["workerVerification", "Worker verification gate"],
  ["thumbnails", "Thumbnail gate"],
  ["dependencyApproval", "Dependency approval secret configured"],
  ["authoritySecret", "Authority secret configured"],
] as const;
function buildReadiness(raw: unknown) {
  const r = record(raw), flags = record(r.flags), queue = record(r.queue);
  const configuration = buildFlagProfile.map(([key, label]) => expectedBoolean(label, flags[key]));
  configuration.push(expectedBoolean("Runner admission gate", r.admissionOpen));
  const transport = r.authorityTransport === "reachable" || r.authorityTransport === "unreachable" || r.authorityTransport === "invalid-endpoint" ? r.authorityTransport : null;
  const runtimeChecks: Check[] = [{ label: "Authority transport from Runner", status: transport === "reachable" ? "partial" : transport === null ? "not-checked" : "fail",
    detail: transport === "reachable" ? "TCP connection to configured authority endpoint succeeded; authentication and saved-source validation not tested." : transport === "invalid-endpoint" ? "Configured authority URL is missing or invalid." : transport === "unreachable" ? "Runner could not connect to its configured authority endpoint." : "Transport not observed." }];
  const admitted = number(queue.admitted), executing = number(queue.executing), waiting = number(queue.waiting), limit = number(queue.limit);
  const known = admitted !== null && executing !== null && waiting !== null && limit !== null && limit > 0 && admitted <= limit && executing <= admitted && waiting === admitted - executing;
  runtimeChecks.push({ label: "Preview startup queue", status: known ? admitted === limit ? "warning" : "partial" : "not-checked",
    detail: known ? `${admitted}/${limit} admitted; ${executing} executing, ${waiting} waiting. Current queue observation only.` : "Queue state not observed." });
  return { configuration, runtimeChecks, flags, transport, admissionOpen: r.admissionOpen };
}
// Fixed, bounded fields only. Never forward arbitrary metric names, paths or log text.
function finite(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : null;
}
function gib(bytes: number): string { return `${(bytes / 1024 ** 3).toFixed(2)} GiB`; }
function capacityChecks(vm: Record<string, unknown>, probe: Record<string, unknown>): Check[] {
  const rows: Check[] = [];
  const host = record(vm.hostCapacity), memory = record(vm.memory), capacity = record(probe.capacity), workspace = record(capacity.workspace);
  const missing = (label: string): Check => ({ label, status: "not-checked", detail: "Current observation unavailable." });
  const free = number(vm.diskFreeBytes), total = number(vm.diskTotalBytes);
  rows.push(free !== null && total !== null && total > 0 && free <= total ? {
    label: "VM disk capacity", status: free / total < 0.15 ? "warning" : "partial",
    detail: `${gib(free)} available of ${gib(total)} (${(100 * free / total).toFixed(1)}% free). Host root filesystem.`
  } : missing("VM disk capacity"));
  const wf = number(workspace.freeBytes), wt = number(workspace.totalBytes), floor = number(capacity.minFreeBytes), percent = finite(capacity.minFreePercent, 1, 50);
  if (wf !== null && wt !== null && wt > 0 && wf <= wt && floor !== null && floor > 0 && percent !== null) {
    const required = Math.max(floor, Math.ceil(wt * (percent / 100))), headroom = wf - required;
    rows.push({ label: "Runner workspace disk reserve", status: headroom < 0 ? "fail" : headroom < 2 * 1024 ** 3 ? "warning" : "partial",
      detail: `${gib(wf)} free; ${gib(required)} required (max of ${gib(floor)} and ${percent}% of ${gib(wt)}). ${headroom < 0 ? `${gib(-headroom)} below reserve` : `${gib(headroom)} above reserve`}. Before outstanding reservations; not an admission guarantee.` });
  } else rows.push(missing("Runner workspace disk reserve"));
  for (const [label, rawFree, rawTotal, unit] of [["VM available RAM", memory.MemAvailableKiB, memory.MemTotalKiB, "memory"], ["VM available swap", memory.SwapFreeKiB, memory.SwapTotalKiB, "swap"]] as const) {
    const f = number(rawFree), t = number(rawTotal);
    rows.push(f !== null && t !== null && f <= t && t <= Number.MAX_SAFE_INTEGER / 1024 ? {
      label, status: unit === "memory" && (f < 524288 || f / t < 0.15) ? "warning" : "partial",
      detail: t === 0 ? "No capacity configured." : `${gib(f * 1024)} available of ${gib(t * 1024)} (${(100 * f / t).toFixed(1)}% free).`
    } : missing(label));
  }
  const cpu = number(host.logicalCpus), load = Array.isArray(host.loadAverage) && host.loadAverage.length === 3 ? host.loadAverage.map(v => finite(v, 0, 1_000_000)) : [];
  rows.push(cpu !== null && cpu > 0 && load.length === 3 && load.every(v => v !== null) ? {
    label: "VM CPU and load", status: load[0]! >= cpu ? "warning" : "partial",
    detail: `${cpu} logical CPUs; load averages (1 / 5 / 15 min): ${load.map(v => v!.toFixed(2)).join(" / ")}. Load is not CPU utilization.`
  } : missing("VM CPU and load"));
  for (const [label, fs] of [["VM root inodes", host], ["Runner workspace inodes", workspace]] as const) {
    const f = number(fs.inodesFree), t = number(fs.inodesTotal);
    rows.push(f !== null && t !== null && t > 0 && f <= t ? { label, status: f / t < 0.1 ? "warning" : "partial", detail: `${f.toLocaleString("en-US")} / ${t.toLocaleString("en-US")} free (${(100*f/t).toFixed(1)}%).` } : missing(label));
  }
  const mem = number(capacity.buildMemoryMiB), cpuQuota = number(capacity.buildCpuQuota), pids = number(capacity.buildPids), install = number(capacity.installMemoryMiB);
  rows.push(mem && cpuQuota && pids && install ? { label: "Runner configured execution budgets", status: "partial", detail: `Build / preview configuration: ${mem} MiB RAM, CPU quota ${cpuQuota} µs, ${pids} PIDs; dependency installer ${install} MiB RAM. Not live usage.` } : missing("Runner configured execution budgets"));
  return rows;
}
// HEALTH2C1B: only the fixed Runner service, not its workspace containers.
// Docker CPU percent is relative to one logical CPU (100% = one core).
function runnerResourceChecks(raw: unknown): Check[] {
  const r = record(raw);
  const missing = (label: string): Check => ({label,status:"not-checked",detail:"No validated live Runner service observation."});
  if (r.status !== "available") return [{label:"Runner service resource sample",status:r.status === "stopped" || r.status === "unavailable" ? "unavailable" : "not-checked",detail:r.status === "stopped" ? "Runner service is stopped; live utilization is not zero." : "Live Runner service statistics unavailable or invalid."}];
  const cpu = finite(r.cpuPercent,0,1_000_000), cores = finite(r.cpuLimitCores,0.000001,1_000_000);
  const memory = number(r.memoryBytes), limit = number(r.memoryLimitBytes);
  const pids = finite(r.pids,0,1_000_000), pidsLimit = finite(r.pidsLimit,1,1_000_000);
  const cpuRatio = cpu !== null && cores !== null ? cpu / (100*cores) : null;
  const memoryRatio = memory !== null && limit !== null && limit > 0 ? memory/limit : null;
  const pidsRatio = pids !== null && Number.isInteger(pids) && pidsLimit !== null && Number.isInteger(pidsLimit) ? pids/pidsLimit : null;
  const relative = (ratio: number | null) => ratio === null ? "No explicit quota observed." : `${(100*ratio).toFixed(1)}% of configured limit.`;
  const status = (ratio: number | null): CheckStatus => ratio !== null && ratio >= 0.85 ? "warning" : "partial";
  return [
    cpu === null ? missing("Runner service CPU") : {label:"Runner service CPU",status:status(cpuRatio),detail:`${(cpu/100).toFixed(2)} CPU cores used (Docker ${cpu.toFixed(1)}%). ${cores === null ? "" : `${cores.toFixed(2)} cores quota; `}${relative(cpuRatio)} Workspace containers excluded.`},
    memory === null ? missing("Runner service memory") : {label:"Runner service memory",status:status(memoryRatio),detail:`${(memory/1024**2).toFixed(1)} MiB used (Docker stats, cache-adjusted). ${limit !== null && limit > 0 ? `${(limit/1024**2).toFixed(1)} MiB limit; ` : ""}${relative(memoryRatio)} Workspace containers excluded.`},
    pids === null || !Number.isInteger(pids) ? missing("Runner service PIDs") : {label:"Runner service PIDs",status:status(pidsRatio),detail:`${pids} tasks (processes and threads). ${pidsRatio === null ? "" : `${pidsLimit} tasks limit; `}${relative(pidsRatio)} Workspace containers excluded.`},
  ];
}
function hostPressureChecks(raw: unknown): Check[] {
  const pressure = record(raw);
  return ([["cpu","VM CPU pressure"],["memory","VM memory pressure"],["io","VM I/O pressure"]] as const).map(([key,label])=>{
    const avg = finite(pressure[key],0,100);
    return avg === null ? {label,status:"not-checked",detail:"Linux PSI observation unavailable."} : {label,status:avg >= 10 ? "warning" : "partial",detail:`${avg.toFixed(2)}% of time with at least one task stalled (Linux PSI some avg10; shared VM, not app-specific). 10% warning threshold is advisory.`};
  });
}
const performanceDurations = [
  ["native_start.stage.operation_total", "Total preview startup"], ["native_start.stage.queue_wait", "Startup queue wait"],
  ["native_start.stage.runner_authorization", "Runner authorization"], ["native_start.stage.workspace_create", "Workspace creation"],
  ["native_start.stage.dependency_install", "Dependency installation"], ["native_start.stage.container_launch", "Container launch"],
  ["native_start.stage.vite_readiness", "Vite readiness"], ["native_start.stage.first_ssr", "First SSR response"],
  ["dependency_layer_lookup", "Dependency layer lookup"], ["dependency_layer_verification", "Dependency layer verification"], ["dependency_layer_publication", "Dependency layer publication"],
  ["startup_detail.detached_attestation.ok", "Detached attestation"], ["startup_detail.native_source_authority.ok", "Saved-source authority success"], ["startup_detail.native_source_authority.error", "Saved-source authority failure"], ["startup_detail.native_source_recheck.ok", "Saved-source recheck"], ["transport_request", "Preview transport"], ["cleanup", "Cleanup duration"],
] as const;
function performanceChecks(raw: unknown, rawProbe: unknown): Check[] {
  const p = record(raw), rows: Check[] = [], probe = record(rawProbe);
  const elapsed = finite(probe.elapsedMs, 0, 60_000), http = number(probe.http);
  const timing = elapsed === null ? "" : ` (${(elapsed/1000).toFixed(2)} s)`;
  const messages: Record<string, string> = {
    "health-not-verified": "Authenticated Runner health was not verified; metrics request skipped.",
    "invalid-port": "Runner metrics port configuration is invalid.",
    "http-error": `Metrics endpoint returned ${http !== null && http >= 100 && http <= 599 ? `HTTP ${http}` : "an HTTP error"}.`,
    "invalid-response": "Metrics response did not contain the expected lifecycle counters.",
    "timeout": "Metrics request exceeded its 12-second collection deadline.",
    "transport-error": "Metrics request failed at the transport layer.",
  };
  const status = probe.status;
  if (status === "available" && number(record(p.startup).started) !== null) {
    rows.push({label:"Authenticated metrics collection", status:"partial", detail:`Metrics response received${timing}. Not an end-to-end readiness test.`});
  } else if (typeof status === "string" && Object.prototype.hasOwnProperty.call(messages, status)) {
    rows.push({label:"Authenticated metrics collection", status:"warning", detail:messages[status] + timing});
  } else {
    rows.push({label:"Authenticated metrics collection", status:"not-checked", detail:"No validated metrics collection outcome."});
  }
  for (const [key, label, fields] of [
    ["startup", "Native preview startups", ["started", "active", "succeeded", "failed", "cancelled"]],
    ["installs", "Dependency installs", ["started", "succeeded", "failed"]],
    ["cleanup", "Preview cleanup", ["attempts", "failures"]],
    ["transport", "Preview transport requests", ["started", "failed", "readinessFailures"]],
    ["layers", "Dependency layer lookups", ["hit", "miss", "rejected", "corrupt", "unavailable"]],
  ] as const) {
    const values = fields.map(k => number(record(p[key])[k]));
    rows.push(values.every(v => v !== null) ? { label, status: fields.some((k,i) => ["failed", "failures", "readinessFailures", "corrupt"].includes(k) && values[i]! > 0) ? "warning" : "partial", detail: fields.map((k,i) => `${k}: ${values[i]}`).join(" · ") + ". Since Runner process start." } : { label, status: "not-checked", detail: "Authenticated metric unavailable." });
  }
  for (const [key, label] of performanceDurations) {
    const d = record(record(p.durations)[key]), count = number(d.count), total = finite(d.totalMs), max = finite(d.maxMs);
    if (count === null || count === 0 || total === null || max === null || max > total + 1) continue;
    rows.push({ label, status: "partial", detail: `${count} samples; mean ${(total/count/1000).toFixed(2)} s; max ${(max/1000).toFixed(2)} s. Process-lifetime aggregate.` });
  }
  return rows;
}

// Inventory counts only; no names, IDs, labels, or readiness claims.
function workspaceInventoryChecks(raw: unknown): Check[] {
  const v = record(raw);
  const messages: Record<string,string> = {
    unavailable:"Executor inventory could not be collected.",
    invalid:"Executor inventory did not match the expected contract.",
    unverified:"Distinct rootless executor mapping not verified for both pools.",
    "bounded-limit":"Executor inventory exceeds the bounded 100-container sample.",
    "scope-conflict":"Executor scope or engine isolation conflict; counts withheld.",
  };
  if (v.status !== "available") return [{label:"Executor inventory",status:v.status === "scope-conflict" ? "warning" : "unavailable",detail:typeof v.status === "string" && Object.prototype.hasOwnProperty.call(messages,v.status) ? messages[v.status] : "No valid executor inventory observation."}];
  const running=number(v.running), stopped=number(v.stopped), other=number(v.other), unclassified=number(v.unclassified);
  if (running===null || stopped===null || other===null || unclassified===null || running+stopped+other+unclassified>100) return [{label:"Executor inventory",status:"not-checked",detail:"Invalid aggregate counts."}];
  return [{label:"Managed workload containers",status:"partial",detail:`${running} running; ${stopped} stopped or created; ${other} other state. Containers are not unique workspaces or users.`},
    {label:"Unclassified executor containers",status:unclassified>0?"warning":"partial",detail:`${unclassified} excluded from managed workload counts. Utilization and runtime readiness not tested.`}];
}

// Independent lifecycle checks: a listening port is not proof of a working tunnel.
function lifecycleChecks(raw: unknown, mac: Record<string, unknown>, vm: Record<string, unknown>, now: number): Check[] {
  const l = record(raw), state = l.virtualboxState, ssh = l.sshIdentity;
  const observed = vm.hostMatches === true;
  const states: Record<string, string> = {running:"Running",poweroff:"Powered off",saved:"Saved",paused:"Paused",aborted:"Aborted",starting:"Starting",stopping:"Stopping",saving:"Saving",restoring:"Restoring",stuck:"Stuck"};
  const knownState = typeof state === "string" && Object.prototype.hasOwnProperty.call(states,state);
  const conflict = observed && knownState && state !== "running";
  const rows: Check[] = [{label:"VirtualBox development VM", status: conflict ? "warning" : !knownState ? "unavailable" : state === "running" ? "partial" : ["poweroff","saved","paused","aborted","stuck"].includes(String(state)) ? "warning" : "partial",
    detail: conflict ? "VM state and SSH observation differ; state may have changed during collection." : knownState ? `${states[String(state)]}. Host-side VirtualBox observation; guest readiness not established.` : "Registered VM state not observed."}];
  rows.push({label:"Development VM SSH", status: observed ? "partial" : ssh === "verified" ? "warning" : ssh === "unexpected-identity" ? "fail" : "unavailable",
    detail: observed ? "Verified development VM returned its health observations." : ssh === "verified" ? "SSH identity verified, but guest health collection did not complete." : ssh === "unexpected-identity" ? "SSH returned an unexpected guest identity; observations rejected." : ssh === "unavailable" ? "SSH identity could not be verified. Check VM state and port 2222." : "SSH access not independently observed."});
  const hostHttp = mac.runnerIngressHttp === 200, guestHttp = observed && vm.runnerIngressHttp === 200;
  rows.push({label:"Runner ingress tunnel", status: hostHttp && guestHttp ? "partial" : observed && guestHttp ? "fail" : hostHttp ? "partial" : "unavailable",
    detail: hostHttp && guestHttp ? "Mac and guest ingress HTTP 200. End-to-end preview not tested." : observed && guestHttp ? mac.runnerTcp8080 === false ? "Guest ingress HTTP 200, but local port 8080 is not reachable. Restore the ingress tunnel." : "Guest ingress HTTP 200, but Mac HTTP health did not pass. Check tunnel or local routing." : hostHttp ? "Mac ingress HTTP 200; guest ingress not independently confirmed." : mac.runnerTcp8080 === true ? "Local port 8080 accepts TCP, but HTTP health not confirmed; remote ingress not verified." : "Ingress path not verified."});
  rows.push({label:"ZoeBuild application port", status: mac.zoebuildTcp3004 === true ? "partial" : mac.zoebuildTcp3004 === false ? "warning" : "not-checked",
    detail: mac.zoebuildTcp3004 === true ? "Local port 3004 accepts TCP; application HTTP and authenticated readiness not tested." : mac.zoebuildTcp3004 === false ? "Local port 3004 not reachable; application may be stopped. Preview authority depends on the application." : "Application port not observed."});
  rows.push({label:"Authority bridge port", status: !observed || typeof vm.authorityBridgeTcp33004 !== "boolean" ? "unavailable" : vm.authorityBridgeTcp33004 === true ? "partial" : "warning",
    detail: !observed || typeof vm.authorityBridgeTcp33004 !== "boolean" ? "Guest bridge not observed." : vm.authorityBridgeTcp33004 === true ? "Guest loopback port 33004 accepts TCP; authority authentication not tested." : mac.zoebuildTcp3004 === false ? "Guest bridge not reachable and local application port is unavailable. Start the application before tunnel recovery." : "Guest loopback port 33004 not reachable; check reverse tunnel."});
  const recovery = record(l.recovery);
  const recoveryDate = typeof recovery.observedAt === "string" && recovery.observedAt.length <= 40 ? Date.parse(recovery.observedAt) : NaN;
  const recoveryMessages: Record<string, {status: CheckStatus; detail: string}> = {
    "delegated-to-launcher": {status:"partial",detail:"Port 3004 occupied; the existing ZoeBuild launcher owns recovery while the application runs. Launcher activity is not independently verified."},
    "ingress-healthy": {status:"partial",detail:"Existing local ingress returned HTTP 200; listener ownership and application readiness are not proven."},
    "listener-review": {status:"warning",detail:"Port 8080 occupied but HTTP health failed. Existing process left unchanged; inspect manually."},
    "vm-unavailable": {status:"unavailable",detail:"Development guest could not be reached; recovery deferred."},
    "guest-ingress-unavailable": {status:"warning",detail:"Verified guest ingress did not return HTTP 200; recovery deferred."},
    "restored": {status:"partial",detail:"Existing recovery helper restored ingress and HTTP 200 was observed. Authority and preview not verified."},
    "helper-failed": {status:"warning",detail:"Existing recovery helper did not establish verified ingress. No existing listener terminated."},
    "local-contract-refused": {status:"warning",detail:"Local checkout, environment or guest identity contract not satisfied; recovery refused."},
    "inspection-unavailable": {status:"warning",detail:"Listener inspection incomplete; recovery refused."},
  };
  const known = typeof recovery.status === "string" && Object.prototype.hasOwnProperty.call(recoveryMessages,recovery.status);
  const current = Number.isFinite(recoveryDate) && recoveryDate <= now + 5000 && now - recoveryDate <= freshMs;
  rows.push({label:"Automatic ingress recovery", ...(known && current ? {...recoveryMessages[String(recovery.status)],detail: recoveryMessages[String(recovery.status)].detail + ` Last observed ${new Date(recoveryDate).toISOString()}.`} : {status:"not-checked" as const,detail:"No fresh observation from the separate local recovery supervisor."})});
  return rows;
}

/** Return only fixed labels, bounded numeric observations and allowlisted failure codes.
 * A basic probe never proves end-to-end readiness. No source, credentials or raw logs. */
export function projectLocalHealthSnapshot(scope: HealthScope, raw: unknown, now = Date.now()) {
  const value = record(raw);
  const date = typeof value.observedAt === "string" && value.observedAt.length <= 40 ? Date.parse(value.observedAt) : NaN;
  const valid = value.schema === "zoeskoul.health-checkpoint.v2" && value.environment === "local-development" && Number.isFinite(date) && date <= now + 5_000;
  const fresh = valid && now - date <= freshMs;
  const checks = unknownChecks(scope);
  const base = { scope, environment: "local-development" as const, observedAt: valid ? new Date(date).toISOString() : null, checks, configuration: [] as Check[], runtimeChecks: [] as Check[], capacityChecks: [] as Check[], performanceChecks: [] as Check[], lifecycleChecks: [] as Check[], inventoryChecks: [] as Check[] };
  if (!fresh) return { ...base, collection: valid ? "stale" as const : "unavailable" as const, recentStartupFailure: null };
  const mac = record(value.mac);
  const vm = record(value.vm);
  const vmKnown = vm.hostMatches === true;
  if (scope === "zoebuild" || scope === "platform") {
    base.lifecycleChecks = lifecycleChecks(value.lifecycle, mac, vm, now);
    if (scope === "platform") base.lifecycleChecks = base.lifecycleChecks.filter(c=>c.label!=="ZoeBuild application port" && c.label!=="Authority bridge port");
  }
  const runners = vmKnown && Array.isArray(vm.runners) ? vm.runners.map(record) : [];
  const runner = record(runners.find(r => r.name === (scope === "zoebuild" ? "zoebuild-runner-runner-1" : "zoeskoul-learning-runner-1")));
  const probe = record(runner.probe);
  const set = (label: string, status: CheckStatus, detail: string) => {
    const index = checks.findIndex(c => c.label === label);
    if (index >= 0) checks[index] = { label, status, detail };
  };
  if (scope === "platform") {
    set("Database", mac.postgresTcp55432 === true ? "partial" : mac.postgresTcp55432 === false ? "fail" : "unavailable",
      mac.postgresTcp55432 === true ? "Local PostgreSQL TCP reachable; query and migration checks pending." : "Local PostgreSQL TCP not confirmed.");
    const free = number(vm.diskFreeBytes), total = number(vm.diskTotalBytes), available = number(record(vm.memory).MemAvailableKiB);
    if (!vmKnown) set("Host resources", "unavailable", "Development VM could not be observed.");
    else if (vm.dockerActive === false) set("Host resources", "fail", "Docker service inactive.");
    else if (vm.dockerActive === true && free !== null && total !== null && total > 0 && free <= total && available !== null) {
      const percent = Math.round(100 * (total - free) / total);
      set("Host resources", percent >= 85 || available < 524_288 ? "warning" : "partial",
        `Docker active; disk ${percent}% used; ${Math.round(available / 1024)} MiB memory available. CPU and capacity admission not checked.`);
    }
    set("Authentication", "partial", "Admin session authorized for this request; cross-service authority not verified.");
    set("Network and ingress", !vmKnown ? "unavailable" : mac.runnerIngressHttp === 200 && vm.runnerIngressHttp === 200 ? "partial" : "fail",
      vmKnown && mac.runnerIngressHttp === 200 && vm.runnerIngressHttp === 200 ? "Mac and VM Runner ingress HTTP 200; full routing and TLS not checked." : "Mac or VM Runner ingress not confirmed.");
  } else {
    const label = scope === "zoebuild" ? "Runner" : "Learning Runner";
    const expectedPool = scope === "zoebuild" ? "zoebuild" : "zoeskoul-learning";
    if (!vmKnown || typeof runner.running !== "boolean") set(label, "unavailable", "Runner inspection unavailable.");
    else if (!runner.running || runner.oomKilled === true || runner.health === "unhealthy" || probe.pool !== expectedPool || record(probe.publicHealth).ok !== true || record(probe.authenticatedHealth).ok !== true)
      set(label, "fail", "Running state, expected pool or authenticated health check did not pass.");
    else set(label, "partial", "Running; expected pool and both HTTP health checks passed. Image policy and end-to-end runtime not verified.");
    if (scope === "zoebuild") {
      set("Preview authority", !vmKnown || !runner.probe ? "unavailable" : vm.authorityBridgeTcp33004 === true && probe.authorityConfigured === true && probe.authorityUrlConfigured === true ? "partial" : "fail",
        vmKnown && vm.authorityBridgeTcp33004 === true && probe.authorityConfigured === true && probe.authorityUrlConfigured === true ? "Bridge TCP reachable; Runner endpoint and secret configured. Authenticated saved-source roundtrip pending." : "Authority bridge or Runner authority configuration not confirmed.");
      set("Preview startup", !vmKnown || !runner.probe ? "unavailable" : probe.developmentStartEnabled === true && mac.zoebuildTcp3004 === true && mac.runnerIngressHttp === 200 ? "partial" : "fail",
        probe.developmentStartEnabled === true && mac.zoebuildTcp3004 === true && mac.runnerIngressHttp === 200 ? "Runner start gate enabled; app port and ingress reachable. Synthetic preview not run." : "Runner start gate or app connectivity not confirmed.");
      set("Worker verification", !vmKnown || !runner.probe ? "unavailable" : probe.workerVerificationEnabled === true ? "partial" : "fail",
        probe.workerVerificationEnabled === true ? "Runner verification flag enabled. Application flag and isolated build not checked." : "Runner verification flag not enabled or not observed.");
    }
  }
  // Keep the profile scoped to ZoeBuild; the same health projection and UI can
  // consume a learning profile later. Do not treat feature gates as runtime proof.
  if (scope === "zoebuild" && vmKnown && runner.running === true && probe.pool === "zoebuild" && probe.previewReadiness && typeof probe.previewReadiness === "object") {
    const readiness = buildReadiness(probe.previewReadiness);
    base.configuration = readiness.configuration;
    base.runtimeChecks = readiness.runtimeChecks;
    if (readiness.transport === "unreachable" || readiness.transport === "invalid-endpoint" || readiness.flags.authoritySecret === false)
      set("Preview authority", "fail", "Runner authority endpoint, transport or credential configuration did not pass.");
    if (readiness.admissionOpen === false || readiness.flags.startup === false || readiness.flags.developmentStart === false || readiness.flags.dependencyApproval === false)
      set("Preview startup", "fail", "Runner admission, startup gate or dependency approval configuration blocks readiness.");
    const hmr = [readiness.flags.developmentRead, readiness.flags.developmentUpdate, readiness.flags.previewHmr, readiness.flags.hmrGateway];
    if (hmr.some(value => value === false)) set("Live HMR", "fail", "One or more required Runner HMR gates are disabled.");
    else if (hmr.every(value => value === true)) set("Live HMR", "partial", "Required Runner HMR gates enabled; application flags, WebSocket and live update not tested.");
  }
  if (scope === "zoebuild" && vmKnown) {
    const scopedProbe = runner.running === true && probe.pool === "zoebuild" ? probe : {};
    base.capacityChecks = capacityChecks(vm, scopedProbe);
    base.performanceChecks = performanceChecks(record(scopedProbe).performance, record(scopedProbe).performanceProbe);
  }
  if (vmKnown && scope === "platform" && vm.hostPressure !== undefined) {
    base.capacityChecks.push(...hostPressureChecks(vm.hostPressure));
  }
  if (vmKnown && scope !== "platform" && runner.resources !== undefined) {
    const expectedPool = scope === "zoebuild" ? "zoebuild" : "zoeskoul-learning";
    // A running service must attest its pool through the existing probe before
    // numeric usage is projected. Never borrow another application's sample.
    const rawResources = record(runner.resources);
    const scoped = rawResources.status === "available" && (runner.running !== true || probe.pool !== expectedPool) ? null : rawResources;
    base.capacityChecks.push(...runnerResourceChecks(scoped));
  }
  if (vmKnown && scope !== "platform" && runner.workspaceInventory !== undefined) {
    const expectedPool = scope === "zoebuild" ? "zoebuild" : "zoeskoul-learning";
    const sample = record(runner.workspaceInventory);
    base.inventoryChecks = workspaceInventoryChecks(sample.status === "available" && (runner.running !== true || probe.pool !== expectedPool) ? {status:"unverified"} : sample);
  }
  const evidence = record(vm.recentStartupFailure);
  const recentStartupFailure = scope === "zoebuild" && vmKnown && typeof evidence.stage === "string" && stages.has(evidence.stage) && typeof evidence.category === "string" && categories.has(evidence.category)
    ? { stage: evidence.stage, category: evidence.category } : null;
  if (scope === "zoebuild" && vmKnown) {
    base.runtimeChecks.push({label:"Recent preview startup failure",
      status:recentStartupFailure ? "fail" : vm.recentStartupLogProbe === "available" ? "not-checked" : "unavailable",
      detail:recentStartupFailure ? `Historical Runner startup failure: ${recentStartupFailure.stage} / ${recentStartupFailure.category}. This does not establish current project readiness.` :
        vm.recentStartupLogProbe === "available" ? "No recognized failure in the bounded recent log sample. End-to-end preview is not verified." : "Recent Runner startup logs not observed."});
  }
  return { ...base, collection: "fresh" as const, recentStartupFailure };
}
