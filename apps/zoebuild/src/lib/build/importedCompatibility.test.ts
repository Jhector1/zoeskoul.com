import { it, expect } from "vitest";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, symlink, writeFile, rm } from "node:fs/promises";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import JSZip from "jszip";
import { TANSTACK_START_TEMPLATE_V1 } from "../../../../../packages/build-template-registry/src/tanstackStartTemplate";
import { pathOf } from "@zoeskoul/learner-workspace/ide/fsTree";
import { prepareCompatibleProject } from "@zoeskoul/build-preparation";
import { WEBSITE_NATIVE_BINARY_MIME_BY_EXTENSION } from "@zoeskoul/build-executor-contracts";
import { parseQuickImportZip } from "./quickImportZip";
import { matchesCompatibilityRevision } from "./zoeVerificationRetryPolicy";
import { EDITOR_REFERENCE_WORKSPACE_FORMAT } from "./editorReferenceWorkspace";
import { readTanstackWorkerArtifact } from "../../../../runner/src/services/build/tanstackWorkerArtifact";
import {
  workerSmokeCommand,
  APPLICATION_HEALTH_ACCEPT,
} from "../../../../runner/src/services/build/tanstackWorkerRuntimePolicy";

import {
  completePublicMedia,
  verifyPublicMedia,
} from "../../../../runner/src/services/build/tanstackPublicMedia";
import type { BuildExecutorBinaryFile } from "@zoeskoul/build-executor-contracts";

async function imported(withMedia = false) {
  const zip = new JSZip();
  for (const f of TANSTACK_START_TEMPLATE_V1.files)
    if (f.path !== "src/routes/api.health.ts") zip.file(f.path, f.content);
  zip.file(
    "src/routes/$.tsx",
    'import {createFileRoute} from "@tanstack/react-router"; export const Route=createFileRoute("/$")({component:()=> <main>Customer fallback</main>});',
  );
  zip.file("src/data/inactive.ts", 'export const old="/media/archived.jpg?q=";');
  if (withMedia) {
    zip.file(
      "src/data/media.ts",
      'export const assets=["/media/hero.mp4?q=","/media/hero.png?v=3","/media/hero.wav","/media/hero.woff"];',
    );
    const config = TANSTACK_START_TEMPLATE_V1.files.find((f) => f.path === "vite.config.ts")!;
    zip.file(config.path, config.content.replace("plugins: [", "build: {copyPublicDir: false}, plugins: ["));
    const font = Buffer.alloc(68);
    font.write("wOFF");
    font.writeUInt32BE(65536, 4);
    font.writeUInt32BE(68, 8);
    font.writeUInt16BE(1, 12);
    font.writeUInt32BE(32, 16);
    font.write("head", 44);
    font.writeUInt32BE(64, 48);
    font.writeUInt32BE(4, 52);
    font.writeUInt32BE(4, 56);
    zip.file("public/media/hero.woff", font);
    zip.file(
      "public/media/hero.png",
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a9kAAAAASUVORK5CYII=",
        "base64",
      ),
    );
    zip.file("public/media/hero.mp4", Buffer.from("000000106674797069736f6d00000000", "hex"));
    zip.file("public/media/hero.wav", Buffer.from("RIFF0000WAVE" + "0".repeat(32)));
  }
  return (await parseQuickImportZip(await zip.generateAsync({ type: "nodebuffer" }))).workspace;
}
import {
  stripVerifiedManagedBinaryWorkspace,
  projectVerifiedManagedBinaryWorkspace,
  hydrateVerifiedManagedBinaryWorkspace,
} from "./managedBinaryWorkspace";

async function managedImport() {
  const workspace = await imported(true);
  const scope = { ownerId: "fixture-owner", buildProjectId: "fixture-project" };
  const sourceVersion = 11,
    objects = new Map<string, Buffer>();
  const bindings = workspace.nodes.flatMap((n) => {
    if (n.kind !== "file" || !n.binary) return [];
    const assetId = "asset_" + n.id.replaceAll("-", "");
    if (!n.binary.checksum) throw Error("Imported object lacks digest");
    const sha256 = n.binary.checksum.slice(7);
    const objectKey = ["project-media", scope.ownerId, scope.buildProjectId, assetId, sha256].join("/");
    objects.set(objectKey, Buffer.from(n.binary.data, "base64"));
    return [
      {
        ...scope,
        nodeId: n.id,
        path: pathOf(workspace.nodes, n.id),
        assetId,
        sha256,
        objectKey,
        mimeType: n.binary.mimeType,
        byteLength: n.binary.sizeBytes,
      },
    ];
  });
  const revision = { ...scope, sourceVersion, bindings };
  const stored = await stripVerifiedManagedBinaryWorkspace({ workspace, scope, revision, sourceVersion });
  const input = { scope, revision, sourceVersion, stored };
  const editor = projectVerifiedManagedBinaryWorkspace(input);
  expect(editor.references).toHaveLength(4);
  expect(editor.workspace.nodes.some((n) => n.kind === "file" && n.binary)).toBe(false);
  const hydrate = () =>
    hydrateVerifiedManagedBinaryWorkspace({ ...input, readObject: async (key) => objects.get(key) ?? null });
  return { objects, editor, hydrate };
}
it("keeps editor descriptors distinct from verified object availability", async () => {
  const { editor, hydrate, objects } = await managedImport();
  const findings = prepareCompatibleProject(
    editor.workspace,
    editor.sourceVersion,
    "tanstack-start-v1",
    editor.references,
  ).inspection;
  expect(findings.media.admitted).toBe(4);
  expect(findings.media.referenced).toBe(5);
  expect(findings.media.unresolved).toBe(1);
  await hydrate();
  const [key, bytes] = [...objects][0]!;
  objects.delete(key);
  await expect(hydrate()).rejects.toThrow("MANAGED_BINARY_OBJECT_INTEGRITY_FAILURE");
  objects.set(key, Buffer.alloc(bytes.length, 0x55));
  await expect(hydrate()).rejects.toThrow("MANAGED_BINARY_OBJECT_INTEGRITY_FAILURE");
});

it("normalizes ZIP and historical imports identically and fences concurrent changes", async () => {
  const w = await imported();
  const original = { ...w, nodes: w.nodes.filter((n) => n.name !== "api.health.ts") };
  const { workspace, inspection } = prepareCompatibleProject(original, 10);
  expect(inspection.media.unresolved).toBe(1);
  expect(inspection.restore).toEqual(["src/routes/api.health.ts"]);
  const envelope = {
    format: EDITOR_REFERENCE_WORKSPACE_FORMAT,
    sourceVersion: 10,
    workspace,
    references: [],
  } as const;
  const head = { ...envelope, sourceVersion: 11, workspace: w };
  const ids = new Set(original.nodes.map((n) => n.id));
  expect(matchesCompatibilityRevision(envelope, head, ids)).toBe(true);
  for (const name of ["index.tsx", "api.health.ts", "$.tsx", "inactive.ts"]) {
    const edited = {
      ...w,
      nodes: w.nodes.map((n) => (n.name === name ? { ...n, content: "concurrent change" } : n)),
    };
    expect(matchesCompatibilityRevision(envelope, { ...head, workspace: edited }, ids)).toBe(false);
  }
  expect(matchesCompatibilityRevision(envelope, { ...head, sourceVersion: 12 }, ids)).toBe(false);
});

// Only the checked-in synthetic template runs here. Point at the preinstalled
// registered starter node_modules. No arbitrary ZIP, package install or Docker.
const dependencies = process.env.ZOEBUILD_FIXTURE_NODE_MODULES;
it.skipIf(!dependencies)(
  "compiles an imported catch-all app before and after restoration and checks its actual production GET",
  async () => {
    const w = await (await managedImport()).hydrate();
    const binaryFiles = w.nodes.flatMap((n) =>
      n.kind === "file" && n.binary ? [{ ...n.binary, path: pathOf(w.nodes, n.id) }] : [],
    ) as BuildExecutorBinaryFile[];
    expect(binaryFiles).toHaveLength(4);
    const source = { files: [], binaryFiles, sourceVersion: 11 };
    const root = await mkdtemp(join(tmpdir(), "zoe-import-"));
    try {
      for (const repaired of [false, true]) {
        const cwd = join(root, repaired ? "after" : "before");
        await mkdir(cwd);
        await symlink(resolve(dependencies!), join(cwd, "node_modules"));
        for (const node of w.nodes) {
          if (node.kind !== "file" || (!repaired && node.name === "api.health.ts")) continue;
          const path = join(cwd, pathOf(w.nodes, node.id));
          await mkdir(dirname(path), { recursive: true });
          await writeFile(path, node.binary ? Buffer.from(node.binary.data, "base64") : node.content);
        }
        await verifyPublicMedia(source, cwd);
        for (const [tool, arg] of [
          ["vite", "build"],
          ["tsc", "--noEmit"],
        ] as const)
          execFileSync(join(cwd, "node_modules/.bin", tool), [arg], {
            cwd,
            env: { PATH: process.env.PATH, NODE_ENV: "production" },
            timeout: 60_000,
          });
        const omitted = await readTanstackWorkerArtifact(cwd);
        expect(omitted.files.some((f) => f.path.startsWith("client/media/"))).toBe(false);
        if (repaired) await completePublicMedia(source, cwd);
        const artifact = await readTanstackWorkerArtifact(cwd);
        if (repaired) await verifyPublicMedia(source, artifact);
        const command = workerSmokeCommand(artifact, WEBSITE_NATIVE_BINARY_MIME_BY_EXTENSION)[3]!
          .replace("/workspace/dist", join(cwd, "dist"))
          .replace("const port=5173;", "const port=0;")
          .replace("console.log('ZOEBUILD_NODE_SERVER_READY')", "console.log(http.address().port)");
        const server = spawn(process.execPath, ["--input-type=module", "-e", command], {
          cwd,
          env: { NODE_ENV: "production" },
          stdio: ["ignore", "pipe", "inherit"],
        });
        try {
          const [line] = await once(server.stdout, "data", { signal: AbortSignal.timeout(10_000) });
          const get = (path: string, accept: string) =>
            fetch("http://127.0.0.1:" + Number(line) + path, {
              headers: { accept },
              redirect: "manual",
              signal: AbortSignal.timeout(8000),
            });
          const home = await get("/", "text/html");
          expect(home.status).toBe(200);
          expect(await home.text()).toContain("headline");
          const health = await get("/api/health", APPLICATION_HEALTH_ACCEPT);
          const json = health.headers.get("content-type")?.startsWith("application/json");
          console.info({
            repaired,
            home: home.status,
            health: health.status,
            json,
            artifact: artifact.sha256,
          });
          if (repaired) {
            for (const file of binaryFiles) {
              const response = await get(file.path.slice(6) + "?q=", "*/*");
              expect(response.status).toBe(200);
              expect(response.headers.get("content-type")?.split(";")[0]).toBe(file.mimeType);
              expect(Buffer.from(await response.arrayBuffer()).toString("base64")).toBe(file.data);
            }
            expect(health.status).toBe(200);
            expect(json).toBe(true);
            expect(await health.json()).toEqual({ ok: true, service: "generated-application" });
          } else expect(health.status === 200 && json).toBeFalsy();
        } finally {
          server.kill();
        }
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  160_000,
);

import { vi } from "vitest";
import { randomBytes, createHash } from "node:crypto";
import { readDurablePlacementReceipt, placementCheckpointRequestParts } from "./zoeDurableMediaPlacement";
import {
  openZoeAgentCheckpoint,
  rebindCompatibilityCheckpoint,
  sealZoeAgentCheckpoint,
} from "./zoeAgentCheckpointStore";
import { aiCreditResultKeyring } from "./aiCreditResultCrypto";
import { obsoleteCompatibilityResult } from "./zoeVerificationRetryPolicy";
import { candidateCommitPolicyDigest } from "./zoeVerifiedCandidateEvidence";

it("reseals only an unchanged pending placement across a canonical revision or obsolete verification policy", async () => {
  const key = randomBytes(32).toString("base64");
  const keyring = aiCreditResultKeyring({ v1: key });
  const head = await imported();
  const original = { ...head, nodes: head.nodes.filter((n) => n.name !== "api.health.ts") };
  const assetId = "asset_" + "a".repeat(32),
    digest = "b".repeat(64);
  const path = "__zoebuild_media/v1/" + assetId + "/image-hero-v1/" + digest + ".webp";
  const placementReceipt = readDurablePlacementReceipt({
    assetId,
    path,
    checksum: "sha256:" + digest,
    usage: "image-hero",
    references: [path],
  });
  const stagedEdits = [
    { path: "src/routes/index.tsx", content: 'export const hero="' + path + '";', create: false },
  ];
  const state = {
    phase: "verification-pending",
    proposalSummary: "Replace hero",
    nextStep: 5,
    stagedEdits,
    fullyReadPaths: [],
    inspected: [],
    observations: [],
    responseCorrections: 0,
  } as const;
  const verificationInterruption = {
    verificationId: "11111111-1111-4111-8111-111111111111",
    reason: "runner-runtime-unverified",
    verifierState: "not-run",
  } as const;
  const draft = {
    format: 1,
    userRequest: "Replace hero",
    funding: "paid",
    placementReceipt,
    conversation: [],
    requestedPage: null,
    state: { ...state, verificationInterruption, verificationPause: "BROWSER_RESOURCE_UNAVAILABLE" },
  } as const;
  const scope = {
    userId: "owner",
    buildProjectId: "import",
    operationId: "zb:edit:import:12345678-1234-4234-8234-123456789abc",
    sourceVersion: 10,
    requestSha256: createHash("sha256")
      .update(JSON.stringify(placementCheckpointRequestParts(draft)))
      .digest("hex"),
  };
  const checkpoint = {
    sourceVersion: 10,
    draft,
    contentSha256: sealZoeAgentCheckpoint(scope, draft, keyring).contentSha256,
  };
  const update = vi.fn(async (_sql: TemplateStringsArray, ...args: unknown[]) => {
    const [sourceVersion, keyId, nonce, tag, ciphertext, contentSha256] = args as [
      number,
      string,
      string,
      string,
      string,
      string,
    ];
    const current = { ...scope, sourceVersion };
    const row = {
      ...current,
      keyId,
      nonce,
      tag,
      ciphertext,
      contentSha256,
      nextStep: 5,
      phase: state.phase,
      stagedFileCount: 1,
    };
    expect(openZoeAgentCheckpoint(current, row, keyring)).toEqual({ ...draft, state });
    if (sourceVersion === 11) expect(() => openZoeAgentCheckpoint(scope, row, keyring)).toThrow();
    return 1;
  });
  const tx = {
    buildProject: {
      findFirst: async () => ({ codeProject: { id: "code", currentVersion: 11, workspace: head } }),
    },
    codeProjectRevision: { findUnique: async () => ({ snapshot: original }) },
    buildManagedBinaryRevision: { findUnique: async () => null },
    $executeRaw: update,
  };
  vi.stubEnv("ZOEBUILD_AI_RESULT_KEY_V1", key);
  vi.stubEnv("ZOEBUILD_AI_RESULT_ACTIVE_KEY_ID", "v1");
  try {
    const retry = (sourceVersion: number) =>
      rebindCompatibilityCheckpoint(tx as never, { ...scope, sourceVersion, checkpoint });
    expect(obsoleteCompatibilityResult(draft.state)).toBe(true);
    expect(
      obsoleteCompatibilityResult({
        ...draft.state,
        verificationInterruption: {
          ...verificationInterruption,
          policySha256: candidateCommitPolicyDigest(false, true),
        },
      }),
    ).toBe(false);
    await retry(10);
    await retry(11);
    update.mockResolvedValueOnce(0);
    await expect(retry(11)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    await expect(retry(12)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    expect(update).toHaveBeenCalledTimes(3);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("admits complete initial and imported batches, withholding incomplete syntax, unresolved imports and pending image edits",async()=>{
  const {coherentWorkingBatch,exactWorkingLease}=await import("./zoeWorkingPreview");
  const workspace=prepareCompatibleProject(await imported(),11).workspace;
  const path="src/data/inactive.ts";
  const state={phase:"working",nextStep:3,fullyReadPaths:[path],responseCorrections:0,inspected:[],observations:[],
    stagedEdits:[{path,content:'export const text="ready";',create:false}]} as const;
  for(const version of [0,1,11])expect(await coherentWorkingBatch(workspace,state,version)).toBe(true);
  for(const content of ["","export const partial = "])
    expect(await coherentWorkingBatch(workspace,{...state,stagedEdits:[{path,content,create:false}]},11)).toBe(false);
  const content='import {text} from "./missing"; export const title=text;';
  const nodes=workspace.nodes.map(n=>n.kind==="file"&&pathOf(workspace.nodes,n.id)===path?{...n,content}:n);
  expect(await coherentWorkingBatch({...workspace,nodes},{...state,stagedEdits:[{path,content,create:false}]},11)).toBe(false);
  expect(await coherentWorkingBatch(workspace,{...state,pendingImage:{} as never},11)).toBe(false);
  const lease={previewId:"private",cursor:1000000003,floor:1000000002,sequence:7};
  expect(exactWorkingLease(lease,"private",lease.cursor)).toBe(true);
  expect(exactWorkingLease(lease,"other",lease.cursor)).toBe(false);
  expect(exactWorkingLease(lease,"private",lease.floor)).toBe(false);
  expect(exactWorkingLease(lease,"private",lease.floor,true)).toBe(true);
  for(const version of [11,lease.floor-1,lease.cursor+1])expect(exactWorkingLease(lease,"private",version,true)).toBe(false);
});
