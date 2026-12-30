import type { ZoeAgentActivityAction, ZoeChatActivity, ZoeVerificationActivityCheck } from "@/lib/build/zoeChatActivity";
import type { WorkerProgress } from "@zoeskoul/build-executor-contracts";

export type ZoeActivityIconName = "commentary" | "inspect" | "files" | "code" | "revise" | "image" | "package" | "terminal" | "browser" | "verify" | "cleanup" | "success" | "warning" | "prepare" | "pointer" | "keyboard" | "database" | "brain" | "globe" | "source-read";

// Model actions describe intent, not completed tool execution. Keep this mapping
// exhaustive so new activity types are deliberately presented rather than guessed.
const modelIcons = {
  list: "files", read: "inspect", read_many: "inspect", inspect: "inspect", search: "inspect",
  patch: "code", stage: "code", read_staged: "inspect", unstage: "revise", propose: "verify",
  mail_prepare:"prepare", shopify_discover: "inspect", database_schema: "inspect", media_list: "image", media_select: "image", media_generate: "image", functional_plan: "verify", page_plan: "files",
} as const satisfies Record<ZoeAgentActivityAction, ZoeActivityIconName>;
const workerIcons = {
  journal: "prepare", workspace: "files", "workspace-permissions": "files",
  "dependency-prepare": "package", "dependency-install": "package", "vite-build": "code",
  typescript: "code", artifact: "inspect", startup: "terminal", ssr: "browser", health: "verify",
  "client-assets": "inspect", browser: "browser", "database-readback":"database", cleanup: "cleanup", "workspace-cleanup": "cleanup",
} as const satisfies Record<WorkerProgress["stage"], ZoeActivityIconName>;
const evidenceIcons = {
  "build-passed": "success", "worker-rejected": "warning", "runtime-passed": "success",
  "runtime-failed": "warning", "browser-passed": "success", "browser-failed": "warning", "browser-warning":"warning",
  "functional-passed": "success", "functional-failed": "warning", "verification-unconfirmed": "warning", "database-passed":"success",
} as const satisfies Record<ZoeVerificationActivityCheck, ZoeActivityIconName>;

export function zoeVerificationEvidenceIcon(check: ZoeVerificationActivityCheck): ZoeActivityIconName {
  return evidenceIcons[check];
}

export function zoeActivityIcon(activity: ZoeChatActivity): ZoeActivityIconName {
  if (activity.kind === "commentary") return "commentary";
  if (activity.kind === "image") return "image";
  if (activity.kind === "browser") return ({navigate:"browser",click:"pointer",fill:"keyboard",select:"keyboard","assert-route":"verify","assert-role":"inspect","assert-text":"inspect","assert-value":"verify",snapshot:"inspect",screenshot:"image",reload:"revise",close:"cleanup",press:"keyboard",resize:"browser",scroll:"pointer",wait:"prepare"} as const)[activity.step.operation];
  if (activity.state === "failed") return "warning";
  if (activity.state === "rejected") return activity.stage === "model" ? "prepare" : "warning";
  if (activity.state === "running" && activity.workerProgress) return workerIcons[activity.workerProgress.stage];
  if (activity.stage === "web-search") return "globe";
  if (activity.stage === "source-read") return "source-read";
  if (activity.stage === "image") return "image";
  if (activity.stage === "verification") return "verify";
  return activity.state === "completed" && activity.action ? modelIcons[activity.action] : "brain";
}
