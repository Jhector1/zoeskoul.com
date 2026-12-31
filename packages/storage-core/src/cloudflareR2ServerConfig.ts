/** Shared SERVER-ONLY secret file reader. Separate explicit subpath; never
 * import from browser code or generated projects. No environment fallback. */
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { BuildMediaR2Configuration } from "./cloudflareR2ObjectStore";

const FILES = {
  "builder-media": "zoebuild-media-r2.json",
  "builder-publish": "zoebuild-publish-r2.json",
  mail: "zoemail-r2.json",
} as const;
const MAX_SECRET_BYTES = 4096;
const unsafe = (): never => { throw Error("BUILD_MEDIA_R2_SECRET_FILE_UNSAFE"); };
const invalid = (): never => { throw Error("BUILD_MEDIA_R2_SECRET_FILE_INVALID"); };
export function readPrivateR2Configuration(kind: keyof typeof FILES): BuildMediaR2Configuration {
  if (!Object.hasOwn(FILES,kind)) throw Error("BUILD_MEDIA_R2_SECRET_FILE_INVALID");
  const path = join(homedir(), ".zoeskoul", "secrets", FILES[kind]);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let raw: Buffer;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o600 ||
        (typeof process.getuid === "function" && stat.uid !== process.getuid()) ||
        stat.size < 1 || stat.size > MAX_SECRET_BYTES) unsafe();
    // Bound the actual read too, in case the file grows after fstat.
    const bytes = Buffer.alloc(MAX_SECRET_BYTES+1);
    let offset = 0;
    while (offset < bytes.length) {
      const n = readSync(fd,bytes,offset,bytes.length-offset,null);
      if (!n) break;
      offset += n;
    }
    if (offset < 1 || offset > MAX_SECRET_BYTES) unsafe();
    raw = bytes.subarray(0,offset);
  } finally { closeSync(fd); }
  let config: unknown;
  try { config = JSON.parse(raw.toString("utf8")); }
  catch { return invalid(); }
  if (!config || typeof config !== "object" || Array.isArray(config) ||
      Object.keys(config).sort().join(",") !== "accessKeyId,accountId,bucket,secretAccessKey") return invalid();
  const { accountId, bucket, accessKeyId, secretAccessKey } = config as Record<string,unknown>;
  if (typeof accountId !== "string" || typeof bucket !== "string" || typeof accessKeyId !== "string" ||
      typeof secretAccessKey !== "string") return invalid();
  return { accountId, bucket, accessKeyId, secretAccessKey };
}
