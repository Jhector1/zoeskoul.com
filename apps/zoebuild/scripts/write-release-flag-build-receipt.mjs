import { writeFileSync } from "node:fs";
// Fixed keys only. Values are closed states, never raw environment values.
const names = [
  "NEXT_PUBLIC_ZOEBUILD_DEVELOPMENT_PREVIEW_STABLE_URL_ENABLED",
  "NEXT_PUBLIC_ZOEBUILD_NATIVE_IFRAME_HMR_ENABLED",
  "NEXT_PUBLIC_ZOEBUILD_DEVELOPMENT_HMR_LOCAL_HTTP_ENABLED",
  "NEXT_PUBLIC_ZOEBUILD_DEVELOPMENT_APPLICATION_RPC_ENABLED",
  "NEXT_PUBLIC_ZOEBUILD_PROJECT_THUMBNAILS_ENABLED",
  "NEXT_PUBLIC_ZOEBUILD_DEVELOPMENT_PREVIEW_EDITOR_ENABLED",
  "ZOEBUILD_BUILD_NATIVE_HMR"
];
const flags = Object.fromEntries(names.map(name => {
  const value = process.env[name];
  return [name, value === "true" || value === "false" ? value : value === undefined || value === "" ? null : "invalid"];
}));
writeFileSync("/app/apps/zoebuild/.zoebuild-release-flag-build.json", JSON.stringify({version:1, flags})+"\n", {flag:"wx", mode:0o444});
