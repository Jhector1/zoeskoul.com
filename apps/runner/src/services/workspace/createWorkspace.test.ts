import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { vi } from "vitest";
import { createWorkspace, ensureWorkspaceRuntimeFiles } from "./createWorkspace.js";

describe("createWorkspace", () => {
    const createdRoots: string[] = [];

    afterEach(async () => {
        await Promise.all(
            createdRoots.splice(0).map((root) =>
                fs.rm(root, {
                    recursive: true,
                    force: true,
                }),
            ),
        );
    });

    it("records an allocated workspace path before creating the directory", async () => {
        let allocated: string | null = null;
        const root = await createWorkspace([], {onWorkspaceAllocated: async candidate => {
            allocated = candidate;
            await expect(fs.stat(candidate)).rejects.toMatchObject({code:"ENOENT"});
        }});
        createdRoots.push(root);
        expect(allocated).toBe(root);
        expect((await fs.stat(root)).isDirectory()).toBe(true);
    });

    it("classifies journal allocation failures without logging paths or error text",async()=>{
        const warning=vi.spyOn(console,"warn").mockImplementation(()=>undefined);
        try {
            await expect(createWorkspace([],{onWorkspaceAllocated:async candidate=>{
                throw new Error(`private-source-and-path:${candidate}`);
            }})).rejects.toThrow("private-source-and-path");
            expect(warning).toHaveBeenCalledOnce();
            expect(warning.mock.calls[0]?.[0]).toBe("RUNNER workspace creation failed");
            expect(warning.mock.calls[0]?.[1]).toMatchObject({stage:"journal-allocation"});
            expect(JSON.stringify(warning.mock.calls)).not.toContain("zoeskoul-run-");
            expect(JSON.stringify(warning.mock.calls)).not.toContain("private-source");
        } finally { warning.mockRestore(); }
    });

    it("accepts .keep starter files for terminal workspaces", async () => {
        const root = await createWorkspace([
            {
                kind: "directory",
                path: "backups",
            },
            {
                kind: "file",
                path: "backups/.keep",
                content: "",
            },
            {
                kind: "file",
                path: "README.md",
                content: "terminal workspace\n",
            },
        ]);

        createdRoots.push(root);

        await expect(
            fs.readFile(path.join(root, "backups", ".keep"), "utf8"),
        ).resolves.toBe("");
        await expect(
            fs.readFile(path.join(root, "README.md"), "utf8"),
        ).resolves.toBe("terminal workspace\n");
    });

    it("rejects a symlinked history file before opening it", async () => {
        const root = await createWorkspace([]);
        createdRoots.push(root);
        await fs.rm(path.join(root, ".bash_history"));
        const outside = path.join(root, "outside-log.txt");
        await fs.writeFile(outside, "protected\n");
        await fs.symlink(outside, path.join(root, ".bash_history"));
        await expect(ensureWorkspaceRuntimeFiles(root)).rejects.toThrow(/Unsafe workspace history entry/);
        await expect(fs.readFile(outside, "utf8")).resolves.toBe("protected\n");
    });

    it("refuses runtime directories routed through a symlink", async () => {
        const root = await createWorkspace([]);
        createdRoots.push(root);
        await fs.symlink("/tmp", path.join(root, "external"));
        await expect(ensureWorkspaceRuntimeFiles(root, ["external/child"])).rejects.toThrow(/Unsafe workspace runtime directory/);
    });

    it("prepares an empty real dependency mountpoint for a restored runtime workspace", async () => {
        const root = await createWorkspace([]);
        createdRoots.push(root);
        const target = path.join(root, "node_modules");
        await expect(fs.lstat(target)).rejects.toMatchObject({code:"ENOENT"});
        await ensureWorkspaceRuntimeFiles(root,["node_modules"]);
        const stat = await fs.lstat(target);
        expect(stat.isDirectory()).toBe(true);
        expect(stat.isSymbolicLink()).toBe(false);
        expect(await fs.readdir(target)).toEqual([]);
        await ensureWorkspaceRuntimeFiles(root,["node_modules"]);
        expect((await fs.lstat(target)).ino).toBe(stat.ino);
    });

    it("rejects file and symlink substitutions at the dependency mountpoint", async () => {
        const root = await createWorkspace([]);
        createdRoots.push(root);
        const target = path.join(root,"node_modules");
        const protectedFile = path.join(root,"protected.txt");
        await fs.writeFile(protectedFile,"protected");
        await fs.writeFile(target,"not a directory");
        await expect(ensureWorkspaceRuntimeFiles(root,["node_modules"])).rejects.toThrow(/Unsafe workspace runtime directory/);
        await fs.unlink(target);
        await fs.symlink(protectedFile,target);
        await expect(ensureWorkspaceRuntimeFiles(root,["node_modules"])).rejects.toThrow(/Unsafe workspace runtime directory/);
        expect(await fs.readFile(protectedFile,"utf8")).toBe("protected");
    });

    it("writes binary starter files without UTF-8 conversion", async () => {
        const bytes = Buffer.from([0, 255, 1, 2, 3, 128]);
        const root = await createWorkspace([
            {
                kind: "file",
                path: "assets/pixel.png",
                encoding: "base64",
                data: bytes.toString("base64"),
                mimeType: "image/png",
                sizeBytes: bytes.byteLength,
            },
        ]);

        createdRoots.push(root);

        await expect(
            fs.readFile(path.join(root, "assets", "pixel.png")),
        ).resolves.toEqual(bytes);
    });

});
