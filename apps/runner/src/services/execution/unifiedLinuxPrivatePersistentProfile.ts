import { isLinuxPolicy, linuxCapabilities, type LinuxPolicy } from "./unifiedLinuxPolicy.js";

/** Private operator proof only. Neither profile grants production admission.
 * Root mode deliberately excludes guest helpers: an administrator can modify
 * every executable and configuration file in the writable guest filesystem. */
export const privatePersistentStandardImage = "sha256:fda07294363c1d9b4cfeaf5bf974c7041311c6d157a631d1a81d1c012086f54f";
export const privatePersistentAdminImage = "sha256:e2a148a488e7ad302211d584c492e7ce18712a4c21607c07af306ceb69810e38";
export const privatePersistentAdminAck = "OPERATOR_ONLY_NO_HARD_QUOTA_NO_SYSTEMD";
// Deliberately omit MKNOD, NET_RAW and SYS_ADMIN. Must be live-tested.
const adminCaps = ["AUDIT_WRITE", "CHOWN", "DAC_OVERRIDE", "FOWNER", "FSETID", "KILL", "NET_BIND_SERVICE", "SETFCAP", "SETGID", "SETPCAP", "SETUID", "SYS_CHROOT"] as const;
export type PrivatePersistentProfile = Readonly<{
  mode: "standard" | "administrator";
  image: string;
  user: "1000:1000" | "0:0";
  workdir: "/workspace" | "/";
  capAdd: readonly string[];
  securityOpt: readonly string[];
  guestHelpers: boolean;
}>;
const standard: PrivatePersistentProfile = Object.freeze({mode:"standard",image:privatePersistentStandardImage,user:"1000:1000",workdir:"/workspace",capAdd:Object.freeze(["CHOWN"]),securityOpt:Object.freeze(["no-new-privileges"]),guestHelpers:true});
const admin: PrivatePersistentProfile = Object.freeze({mode:"administrator",image:privatePersistentAdminImage,user:"0:0",workdir:"/",capAdd:Object.freeze(adminCaps),securityOpt:Object.freeze([]),guestHelpers:false});
export function privatePersistentProfile(policy: LinuxPolicy, configuration: Readonly<Record<string,string|undefined>>): PrivatePersistentProfile {
  const deny=()=>{throw Error("PERSISTENT_PRIVATE_POLICY_DENIED");};
  if(configuration.NODE_ENV!=="development" || configuration.ZOESKOUL_LEARNING_PERSISTENT_PRIVATE_PROOF!=="true" || configuration.RUNNER_EXECUTION_POOL!=="zoeskoul-learning" || !isLinuxPolicy(policy)) return deny();
  const c=policy.capabilities,l=policy.limits;
  if(!c.persistentStorage || l.memoryMiB>512 || l.cpuMillicores>500 || l.maxTerminals>2 || l.lifetimeMinutes>60) return deny();
  if(!c.administrator && !c.rootSafePersistence && !linuxCapabilities.some(k=>k!=="persistentStorage"&&c[k]) && l.pids<=64) return standard;
  if(c.administrator && c.rootSafePersistence && !linuxCapabilities.some(k=>!["administrator","rootSafePersistence","persistentStorage"].includes(k)&&c[k]) && l.pids<=256 && configuration.ZOESKOUL_LEARNING_PERSISTENT_PRIVATE_ADMIN_ACK===privatePersistentAdminAck) return admin;
  return deny();
}
