import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  readFileSync,
} from "node:fs";

import {
  afterEach,
  describe,
  expect,
  it,
} from "vitest";

import {
  buildProductionBuildContainerOptions,
  readProductionBuildArtifact,
} from "./executeProductionBuild.js";

const roots:
  string[] = [];

afterEach(
  async () => {
    await Promise.all(
      roots
        .splice(0)
        .map(
          (root) =>
            fs.rm(
              root,
              {
                recursive:
                  true,
                force:
                  true,
              },
            ),
        ),
    );
  },
);

describe(
  "trusted React production build executor",
  () => {
    it(
      "uses direct argv in the dedicated non-interactive build sandbox",
      () => {
        const options =
          buildProductionBuildContainerOptions({
            workspaceDir:
              "/workspaces/build-test",

            command: [
              "pnpm",
              "build",
            ],

            step:
              "build",
          });

        expect(
          options.Cmd,
        ).toEqual([
          "pnpm",
          "build",
        ]);

        expect(
          options.AttachStdin,
        ).toBe(false);

        expect(
          options.Tty,
        ).toBe(false);

        expect(
          options.OpenStdin,
        ).toBe(false);

        expect(
          options.Labels[
            "com.zoeskoul.runner.purpose"
          ],
        ).toBe(
          "production-build",
        );

        expect(
          options.Labels[
            "com.zoeskoul.runner.profile"
          ],
        ).toBe(
          "build-production-react-vite-v1",
        );

        expect(
          options.HostConfig,
        ).toMatchObject({
          ReadonlyRootfs:
            true,

          Privileged:
            false,

          CapDrop: [
            "ALL",
          ],

          SecurityOpt: [
            "no-new-privileges:true",
          ],
        });

        expect(
          options
            .HostConfig
            .Binds
            .join(" "),
        ).not.toContain(
          "docker.sock",
        );
      },
    );

    it(
      "captures only bounded dist output as base64",
      async () => {
        const root =
          await fs.mkdtemp(
            path.join(
              os.tmpdir(),
              "zoebuild-production-artifact-",
            ),
          );

        roots.push(
          root,
        );

        await fs.mkdir(
          path.join(
            root,
            "dist",
            "assets",
          ),
          {
            recursive:
              true,
          },
        );

        await fs.writeFile(
          path.join(
            root,
            "dist",
            "index.html",
          ),
          "<h1>Hello</h1>",
        );

        await fs.writeFile(
          path.join(
            root,
            "dist",
            "assets",
            "app.bin",
          ),
          Buffer.from([
            0,
            255,
            10,
          ]),
        );

        const artifact =
          await readProductionBuildArtifact(
            root,
          );

        expect(
          artifact,
        ).toMatchObject({
          type:
            "static-directory",

          outputPath:
            "dist",

          totalBytes:
            17,
        });

        expect(
          artifact.sha256,
        ).toMatch(
          /^[a-f0-9]{64}$/,
        );

        const binary =
          artifact.files.find(
            (file) =>
              file.path ===
              "assets/app.bin",
          );

        expect(
          binary,
        ).toEqual({
          path:
            "assets/app.bin",

          encoding:
            "base64",

          data:
            Buffer.from([
              0,
              255,
              10,
            ]).toString(
              "base64",
            ),
        });
      },
    );

    it(
      "owns two one-shot steps, cleanup, and no shell or PTY",
      () => {
        const source =
          readFileSync(
            new URL(
              "./executeProductionBuild.ts",
              import.meta.url,
            ),
            "utf8",
          );

        expect(
          source,
        ).toContain(
          "plan.installCommand",
        );

        expect(
          source,
        ).toContain(
          "plan.buildCommand",
        );

        expect(
          source,
        ).toContain(
          "cleanupWorkspaceNow",
        );

        expect(
          source,
        ).toMatch(
          /container\s*\.remove/,
        );

        expect(
          source,
        ).not.toContain(
          "child_process",
        );

        expect(
          source,
        ).not.toContain(
          "shell:",
        );

        expect(
          source,
        ).not.toContain(
          "pty-runner",
        );
      },
    );
  },
);


describe("trusted dependency-backed Worker sandbox",()=>{
  const lease={nodeModulesDir:`/workspaces/.zoebuild-preview-dependency-layers-v1/${"a".repeat(64)}/node_modules`,release:()=>{}};
  const immutableImageId=`sha256:${"b".repeat(64)}`;
  const input={workspaceDir:"/workspaces/build-test",command:["pnpm","exec","vite","build"],step:"build" as const};
  it("uses the immutable runtime, readonly layer, and per-container scratch",()=>{
    const o=buildProductionBuildContainerOptions({...input,dependencyLease:lease,immutableImageId});
    const [uid,gid]=o.User.split(":");
    expect(o.Image).toBe(immutableImageId);
    expect(o.HostConfig.Binds).toEqual(["/workspaces/build-test:/workspace:rw",`${lease.nodeModulesDir}:/workspace/node_modules:ro`]);
    expect(o.HostConfig.Tmpfs["/workspace/node_modules/.vite-temp"]).toBe(`rw,noexec,nosuid,nodev,size=16m,uid=${uid},gid=${gid},mode=0700`);
    expect(o.HostConfig).toMatchObject({NetworkMode:"none",Privileged:false,ReadonlyRootfs:true});
  });
  it("refuses a mutable image, an install mount, or an out-of-store path",()=>{
    expect(()=>buildProductionBuildContainerOptions({...input,dependencyLease:lease})).toThrow();
    expect(()=>buildProductionBuildContainerOptions({...input,dependencyLease:lease,immutableImageId:"tag"})).toThrow();
    expect(()=>buildProductionBuildContainerOptions({...input,step:"install",dependencyLease:lease,immutableImageId})).toThrow();
    expect(()=>buildProductionBuildContainerOptions({...input,dependencyLease:{...lease,nodeModulesDir:"/outside/node_modules"},immutableImageId})).toThrow();
  });
});
