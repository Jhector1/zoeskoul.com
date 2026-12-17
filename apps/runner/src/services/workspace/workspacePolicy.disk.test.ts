import fs from "node:fs/promises";
import fsSync from "node:fs";
import { runInNewContext } from "node:vm";
import { STRICT_USAGE_WORKER_SOURCE, scanStrictWorkspaceUsage } from "./workspaceStrictUsageWorker.js";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "../../lib/env.js";
import { getDirectoryUsage, getStrictDirectoryUsage, reserveWorkspaceRootCapacity, assertRunnerFilesystemHasCapacity } from "./workspacePolicy.js";

describe("workspace disk usage scanner", () => {
  let root: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "zoe-workspace-usage-"));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true });
  });

  it("reports a typed disk-headroom failure for both capacity checks", async () => {
    vi.spyOn(fs,"statfs").mockResolvedValue({type:0,bsize:4096,blocks:1e9,bfree:0,bavail:0,files:1e9,ffree:1e9} as never);
    await expect(assertRunnerFilesystemHasCapacity(root)).rejects.toMatchObject({code:"RUNNER_DISK_LOW"});
    await expect(reserveWorkspaceRootCapacity(root,0)).rejects.toMatchObject({code:"RUNNER_DISK_LOW"});
  });

  it("counts nested bytes and entries", async () => {
    await fs.mkdir(path.join(root, "nested"), { recursive: true });
    await fs.writeFile(path.join(root, "a.txt"), "1234");
    await fs.writeFile(path.join(root, "nested", "b.txt"), "123456");

    await expect(getDirectoryUsage(root)).resolves.toEqual({
      bytes: 10,
      entries: 3,
    });
  });

  it("stops scanning once a byte or entry ceiling is exceeded", async () => {
    await fs.writeFile(path.join(root, "a.txt"), "123456");
    await fs.writeFile(path.join(root, "b.txt"), "abcdef");

    const byBytes = await getDirectoryUsage(root, { maxBytes: 5 });
    expect(byBytes.bytes).toBeGreaterThan(5);

    const byEntries = await getDirectoryUsage(root, { maxEntries: 1 });
    expect(byEntries.entries).toBeGreaterThan(1);
  });

  it("does not follow a final-component symlink while accounting bytes",async()=>{
    const outside=path.join(os.tmpdir(),`zoe-workspace-outside-${process.pid}.txt`);
    await fs.writeFile(outside,"x".repeat(4096));
    try {
      await fs.symlink(outside,path.join(root,"linked.txt"));
      await fs.writeFile(path.join(root,"owned.txt"),"1234");
      await expect(getStrictDirectoryUsage(root)).resolves.toEqual({bytes:4,entries:2});
    } finally {await fs.rm(outside,{force:true});}
  });

  it("accounts a representative wide tree with bounded concurrent metadata I/O",async()=>{
    // Build the same fixture without redundant mkdir calls or unbounded writes.
    await Promise.all(Array.from({length:16},(_,index)=>
      fs.mkdir(path.join(root,`d-${index}`))));
    for(let start=0;start<512;start+=32){
      await Promise.all(Array.from({length:32},(_,offset)=>{
        const index=start+offset;
        return fs.writeFile(path.join(root,`d-${index%16}`,`f-${index}.txt`),"12345678");
      }));
    }
    await expect(getStrictDirectoryUsage(root)).resolves.toEqual({bytes:4096,entries:528});
  },30_000);
  it("counts hardlinks per name, and refuses an incomplete strict scan", async()=>{
    await fs.writeFile(path.join(root,"one"),"1234");
    await fs.link(path.join(root,"one"),path.join(root,"two"));
    await expect(getStrictDirectoryUsage(root)).resolves.toEqual({bytes:8,entries:2});
    await expect(getStrictDirectoryUsage(path.join(root,"missing"))).rejects.toThrow("Runner workspace accounting incomplete.");
  });

  // Execute the exact worker program with controlled filesystem faults. Mocks
  // in the parent process cannot intercept syscalls in a Worker thread.
  function runFaultedWorker(dir:string, overrides:Partial<typeof fsSync>) {
    let result:unknown;
    runInNewContext(STRICT_USAGE_WORKER_SOURCE, {
      process:{platform:process.platform},
      require:(id:string)=> {
        if(id==="node:fs")return {...fsSync,...overrides};
        if(id==="node:path")return path;
        if(id==="node:worker_threads")return {
          workerData:{root:dir,limits:{}},parentPort:{postMessage:(value:unknown)=>{result=value;}},
        };
        throw Error("unexpected module");
      },
    });
    return result;
  }

  it("fails closed when enumeration fails",()=>{
    expect(runFaultedWorker(root,{opendirSync:()=>{throw Object.assign(Error("private path"),{code:"EACCES"});}})).toEqual({ok:false});
  });

  it("refuses a symlink root and a directory replaced during enumeration",async()=>{
    const nested=path.join(root,"nested");
    const moved=path.join(root,"moved");
    await fs.mkdir(nested);
    await fs.writeFile(path.join(nested,"file"),"1234");
    const original=fsSync.opendirSync.bind(fsSync);
    expect(runFaultedWorker(nested,{opendirSync:(target,options)=>{
      const opened=original(target,options);
      fsSync.renameSync(nested,moved);
      fsSync.symlinkSync(moved,nested);
      return opened;
    }})).toEqual({ok:false});
    await expect(getStrictDirectoryUsage(nested)).rejects.toThrow("accounting incomplete");
    await expect(getStrictDirectoryUsage(root)).resolves.toEqual({bytes:4,entries:3});
  });

  it("keeps strict byte and entry ceilings and handles concurrent worker calls",async()=>{
    await fs.writeFile(path.join(root,"one"),"123456");
    await fs.writeFile(path.join(root,"two"),"abcdef");
    const [byBytes,byEntries,...full]=await Promise.all([
      getStrictDirectoryUsage(root,{maxBytes:5}),
      getStrictDirectoryUsage(root,{maxEntries:1}),
      ...Array.from({length:5},()=>getStrictDirectoryUsage(root)),
    ]);
    expect(byBytes.bytes).toBeGreaterThan(5);
    expect(byEntries.entries).toBeGreaterThan(1);
    for(const usage of full)expect(usage).toEqual({bytes:12,entries:2});
  });

  it.skipIf(process.platform !== "linux")("preserves strict accounting on the ZoeBuild Linux provider",async()=>{
    vi.stubEnv("RUNNER_EXECUTION_POOL", "zoebuild");
    try {
      const nested=path.join(root,"nested");
      await fs.mkdir(nested);
      await fs.writeFile(path.join(root,"file"),"123456");
      await fs.link(path.join(root,"file"),path.join(nested,"hardlink"));
      await fs.symlink("/etc/passwd",path.join(root,"external"));
      await fs.symlink(nested,path.join(root,"dirlink"));
      await expect(scanStrictWorkspaceUsage(root)).resolves.toEqual({bytes:12,entries:5});
      const results=await Promise.all(Array.from({length:6},()=>scanStrictWorkspaceUsage(root)));
      for(const result of results) expect(result).toEqual({bytes:12,entries:5});
      expect((await scanStrictWorkspaceUsage(root,{maxBytes:5})).bytes).toBeGreaterThan(5);
      expect((await scanStrictWorkspaceUsage(root,{maxEntries:1})).entries).toBeGreaterThan(1);
      await expect(scanStrictWorkspaceUsage(path.join(root,"dirlink"))).rejects.toThrow("accounting incomplete");
      await expect(scanStrictWorkspaceUsage(path.join(root,"missing"))).rejects.toThrow("accounting incomplete");
      let deep=nested;
      for(let i=0;i<128;i++){deep=path.join(deep,"d");await fs.mkdir(deep);}
      await expect(scanStrictWorkspaceUsage(root)).rejects.toThrow("accounting incomplete");
      // A ceiling may safely stop before traversing an excessive depth.
      expect((await scanStrictWorkspaceUsage(root,{maxEntries:0})).entries).toBe(1);
    } finally { vi.unstubAllEnvs(); }
  });

  it("keeps a ledger alive across zero-byte and queued reservations",async()=>{
    const defer=()=>{let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return {promise,resolve};};
    const limit=env.maxWorkspaceRootBytes;
    const big=Math.floor(limit*0.7);
    vi.spyOn(fs,"statfs").mockResolvedValue({type:0,bsize:4096,blocks:1e9,bfree:1e9,bavail:1e9,files:1e9,ffree:1e9} as never);
    const first=await reserveWorkspaceRootCapacity(root,1);
    const entered=defer(),resume=defer();
    vi.spyOn(fs,"mkdir").mockImplementationOnce(async()=>{entered.resolve();await resume.promise;return undefined;});
    const zero=reserveWorkspaceRootCapacity(root,0);
    await entered.promise;
    first();
    const a=reserveWorkspaceRootCapacity(root,big);
    resume.resolve();
    const releaseZero=await zero;
    const b=reserveWorkspaceRootCapacity(root,big);
    const rejected=expect(b).rejects.toThrow("cannot reserve additional storage");
    const releaseA=await a;
    try { await rejected; }
    finally { releaseA(); releaseA(); releaseZero(); }
    const again=await reserveWorkspaceRootCapacity(root,big);
    again();
  });

});
