import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

// Keep Node-only regression code outside the browser package TypeScript source tree.
const nativeLoaderAvailable = process.allowedNodeEnvironmentFlags.has("--experimental-strip-types") || Number(process.versions.node.split(".")[0]) >= 23;

test("the public preferences export loads through Node's native TypeScript loader", { skip: !nativeLoaderAvailable }, () => {
  const flags = process.allowedNodeEnvironmentFlags.has("--experimental-strip-types") ? ["--experimental-strip-types"] : [];
  const script = execFileSync(process.execPath, [
    ...flags, "--input-type=module", "-e",
    'import {preferenceAppearanceScript} from "@zoeskoul/preferences"; process.stdout.write(preferenceAppearanceScript());',
  ], { cwd: new URL("..", import.meta.url), encoding: "utf8", timeout: 15000 });
  assert.ok(script.includes("colorScheme"));
  for (const [theme, code, stale] of [["light", "l", "dark"], ["dark", "d", "light"]]) {
    const classes = new Set(["font-class", stale]);
    const root = {
      classList: { toggle: (key, on) => on ? classes.add(key) : classes.delete(key) },
      dataset: { theme: stale }, style: { colorScheme: "" },
    };
    new Function("document", "localStorage", "matchMedia", script)(
      { documentElement: root, cookie: `zoeskoul.preferences=v2.en.${code}.16.1.0` },
      { getItem: () => stale }, () => ({ matches: stale === "dark" }),
    );
    assert.equal(root.dataset.theme, theme);
    assert.equal(root.style.colorScheme, theme);
    assert.deepEqual([...classes].sort(), ["font-class", theme].sort());
  }
});
