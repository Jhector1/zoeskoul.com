import {readFileSync} from "node:fs";
import { describe, expect, it } from "vitest";
import { adapters, toolchainPolicy, resolveToolchain, requireToolchainImage, OJ_BINARY_SHA256,
  assertPreviewToolchainPath, toolchainVersion, OJ_VERSION } from "./zoeToolchain.js";

describe("trusted Runner toolchain selection",()=>{
  it("defaults to Vite and isolates preview overrides from builds",()=>{
    for(const operation of ["preview","build"] as const)
      expect(resolveToolchain(operation,"a",toolchainPolicy({}))).toBe(adapters.vite);
    const canary=toolchainPolicy({ZOEBUILD_OJ_PREVIEW_PROJECTS:"a,c"});
    expect(resolveToolchain("preview","a",canary)).toBe(adapters.oj);
    expect(resolveToolchain("preview","b",canary)).toBe(adapters.vite);
    expect(resolveToolchain("build","a",canary)).toBe(adapters.vite);
    const global=toolchainPolicy({ZOEBUILD_PREVIEW_TOOLCHAIN:"oj"});
    expect(resolveToolchain("preview","b",global)).toBe(adapters.oj);
    expect(resolveToolchain("build","b",global)).toBe(adapters.vite);
  });
  it("rejects invalid selections and unavailable build capabilities without fallback",()=>{
    for(const value of ["","OJ","vite --help"," oj","unknown"]){
      expect(()=>toolchainPolicy({ZOEBUILD_PREVIEW_TOOLCHAIN:value})).toThrow(/INVALID/);
      expect(()=>toolchainPolicy({ZOEBUILD_BUILD_TOOLCHAIN:value})).toThrow(/INVALID/);
    }
    for(const value of ["","a,a","*","a, b","a,,b"])
      expect(()=>toolchainPolicy({ZOEBUILD_OJ_PREVIEW_PROJECTS:value})).toThrow(/CANARY/);
    expect(()=>resolveToolchain("build","a",toolchainPolicy({ZOEBUILD_BUILD_TOOLCHAIN:"oj"}))).toThrow(/ARTIFACT_UNSUPPORTED/);
  });
  it("matches the exact version and digest in the runtime and rollout gate",()=>{
    expect(OJ_VERSION).toBe("0.5.20");
    for(const relative of ["../../../runtime/Dockerfile.oj","../../../../../zoe-infra/hosts/runner/shared/pool-common.sh"]){
      const source=readFileSync(new URL(relative,import.meta.url),"utf8");
      expect(source).toContain(OJ_BINARY_SHA256);
      expect(source).toContain(OJ_VERSION);
    }
  });
  it("requires a pinned Linux amd64 image only for OJ",()=>{
    const image={Architecture:"amd64",Os:"linux",Config:{Labels:{"com.zoeskoul.runner.oj-sha256":OJ_BINARY_SHA256}}};
    expect(()=>requireToolchainImage("vite",{})).not.toThrow();
    expect(()=>requireToolchainImage("oj",image)).not.toThrow();
    for(const invalid of [{},{...image,Architecture:"arm64"},{...image,Config:{Labels:{}}}])
      expect(()=>requireToolchainImage("oj",invalid)).toThrow(/UNAVAILABLE/);
    expect(toolchainVersion("oj",[])).toBe(OJ_VERSION);
    expect(toolchainVersion("vite",[{path:"package.json",content:'{"devDependencies":{"vite":"8.1.5"}}'}])).toBe("8.1.5");
  });
  it("keeps private controls off the HTTP gateway",()=>{
    for(const path of ["/__oj","/%5F%5Fhmr_gate","/@oj-start/hmr?g=1","/.oj-cache/a","/@oj/env","/@oj/tanstack/routes.json"])
      expect(()=>assertPreviewToolchainPath(path,"oj")).toThrow(/DENIED/);
    for(const path of ["/","/products/42","/@oj-start/live-reload.js?g=1","/@oj/client.js","/media/a.m4a"])
      expect(()=>assertPreviewToolchainPath(path,"oj")).not.toThrow();
  });
});
