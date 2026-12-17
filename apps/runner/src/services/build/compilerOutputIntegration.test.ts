import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { extractBundlerIssues, extractCompilerLocations, scopeBundlerIssues } from "./trustedBuildFailureDiagnostics.js";

const require = createRequire(import.meta.url);
const testDependencies = createRequire(require.resolve("vitest/package.json"));
const vitePackage = testDependencies.resolve("vite/package.json");
const viteDependencies = createRequire(vitePackage);
const sourcePath = "src/data/projects.ts";
const source = "export const projects = [\n  { title: <strong>Studio</strong> },\n];";

it("extracts actionable locations from actual Vite, esbuild and TypeScript CLI stderr", () => {
  const root = mkdtempSync(join(tmpdir(), "zoebuild-compiler-fixture-"));
  try {
    mkdirSync(join(root, "src/data"), {recursive:true});
    writeFileSync(join(root, sourcePath), source);
    writeFileSync(join(root, "index.html"), '<script type="module" src="/src/data/projects.ts"></script>');
    const run = (entry: string, args: string[], native = false, exitCode = 1) => {
      const result = spawnSync(native ? entry : process.execPath, native ? args : [entry, ...args], {
        cwd: root, timeout: 15_000, maxBuffer: 512 * 1024,
      });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(exitCode);
      return Buffer.concat([result.stdout, Buffer.from("\n"), result.stderr]);
    };
    const vite = join(dirname(vitePackage), "bin/vite.js");
    const esbuild = join(dirname(viteDependencies.resolve("esbuild/package.json")), "bin/esbuild");
    const tsc = join(dirname(require.resolve("typescript/package.json")), "bin/tsc");
    const assertSyntax = (logs: Buffer) => {
      const issues = scopeBundlerIssues(extractBundlerIssues(logs), new Map([[sourcePath, source]]));
      expect(issues, logs.toString()).toContainEqual(expect.objectContaining({
        code: "SYNTAX_ERROR", path: sourcePath, line: 2, column: expect.any(Number),
      }));
    };
    assertSyntax(run(vite, ["build"]));
    assertSyntax(run(esbuild, [sourcePath, "--bundle"], true));
    expect(extractCompilerLocations(run(tsc, ["--noEmit", "--pretty", "false", sourcePath], false, 2)))
      .toContainEqual(expect.objectContaining({path:sourcePath, line:2, column:expect.any(Number)}));
    const missing = 'import { projects } from "./missing"; console.log(projects);';
    writeFileSync(join(root, sourcePath), missing);
    expect(scopeBundlerIssues(extractBundlerIssues(run(vite, ["build"])),new Map([[sourcePath,missing]])))
      .toContainEqual(expect.objectContaining({code:"UNRESOLVED_IMPORT",path:sourcePath,subject:"./missing"}));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 45_000);
