import {createHash} from "node:crypto";

/** Keep every existing v1 identity namespace and field ordering unchanged. */
export function projectUploadAssetId(identity:readonly string[],bytes:Uint8Array):string {
  const sha=createHash("sha256").update(bytes).digest("hex");
  return `asset_${createHash("sha256").update(JSON.stringify([...identity,sha])).digest("hex").slice(0,32)}`;
}
