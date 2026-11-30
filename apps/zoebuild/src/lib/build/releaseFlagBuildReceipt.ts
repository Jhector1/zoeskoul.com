import "server-only";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { observeReleaseFlags, releaseFeatureFlags, type FlagSnapshot } from "@zoeskoul/build-executor-contracts";
const filename="/app/apps/zoebuild/.zoebuild-release-flag-build.json";
/** Production image build evidence. Never infer compiled values from runtime env overrides. */
export async function readReleaseFlagBuildReceipt(): Promise<{browser:FlagSnapshot; image:FlagSnapshot}|null> {
  try {
    const file=await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat=await file.stat(); if(!stat.isFile() || stat.uid!==0 || (stat.mode & 0o222)!==0 || stat.size<1 || stat.size>4096) return null;
      const buffer=Buffer.alloc(4097);const {bytesRead}=await file.read(buffer,0,buffer.length,0);if(bytesRead!==stat.size)return null;
      const raw=JSON.parse(buffer.subarray(0,bytesRead).toString("utf8"));
      if(raw?.version!==1 || !raw.flags || typeof raw.flags!=="object" || Array.isArray(raw.flags)) return null;
      const names=releaseFeatureFlags.filter(row=>row.service==="browser-build"||row.service==="image-build").map(row=>row.name);
      if(Object.keys(raw.flags).length!==names.length)return null;
      const flags:Record<string,string|undefined>={};
      for(const name of names){if(!Object.prototype.hasOwnProperty.call(raw.flags,name)||!["true","false","invalid",null].includes(raw.flags[name]))return null;flags[name]=raw.flags[name]===null?undefined:raw.flags[name];}
      return {browser:observeReleaseFlags("browser-build",flags,"production"),image:observeReleaseFlags("image-build",flags,"production")};
    } finally {await file.close();}
  } catch {return null;}
}
