import { getPrismaClient } from "@zoeskoul/db";
import { aiCreditResultKeyring, openAiCreditResult } from "../src/lib/build/aiCreditResultCrypto";
import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import { runZoeProjectAgent, ZoeProjectAgentError } from "../src/lib/build/zoeProjectAgentLoop";
import { prepareTanstackReviewedEdit } from "../src/lib/build/zoeTanstackEditProposal";
import { isTanstackCreatableSource } from "../src/lib/build/zoeTanstackSourcePolicy";
import { BuildWorkspaceMutationError } from "../src/lib/build/buildWorkspaceMutation";
import { ZoeEditInputError } from "../src/lib/build/zoeTargetedSourceEdit";
import { verifyTanstackWorkerEditCandidate } from "../src/lib/build/zoeTanstackWorkerCandidate";
import { commitVerifiedTanstackReviewedEdit } from "../src/lib/build/zoeTanstackReviewedCommit";
import { createPrismaBuildProjectSourceWriter } from "../src/lib/build/saveBuildProjectSource";
import { saveBuildProjectSourceCommand } from "@zoeskoul/build-application";
import { listZoeEditableFiles } from "../src/lib/build/zoeTargetedSourceEdit";
import { pathOf } from "@zoeskoul/learner-workspace/ide/fsTree";

const USER_ID = "cmt4l07dg000cgqdlou8oshpk";

type Row = {
  createdAt: Date;
  maximumUnits: bigint;
  settledUnits: bigint;
  idempotencyKey: string;
  requestSha256: string;
  providerResponseId: string;
  keyId: string;
  nonce: string;
  tag: string;
  ciphertext: string;
  contentSha256: string;
};

async function main() {
 const db = getPrismaClient();
 try {
  const ring = aiCreditResultKeyring({
    v1: process.env.ZOEBUILD_AI_RESULT_KEY_V1,
    v2: process.env.ZOEBUILD_AI_RESULT_KEY_V2,
    v3: process.env.ZOEBUILD_AI_RESULT_KEY_V3,
    activeKeyId: process.env.ZOEBUILD_AI_RESULT_ACTIVE_KEY_ID,
  });
  const rows = await db.$queryRaw<Row[]>`
    SELECT r."createdAt", r."maximumUnits", r."settledUnits", r."idempotencyKey",
      p."requestSha256", p."providerResponseId", j."keyId", j."nonce", j."tag",
      j."ciphertext", j."contentSha256"
    FROM "AiCreditReservation" r
    JOIN "AiCreditProviderRequest" p ON p."reservationId" = r.id
    JOIN "AiCreditResultJournal" j ON j."reservationId" = r.id
    WHERE r."userId" = ${USER_ID} AND r.status = 'settled'
    ORDER BY r."createdAt" DESC LIMIT 15`;

  for (const [reverseIndex, row] of [...rows].reverse().entries()) {
    const key = ring.keys[row.keyId as "v1" | "v2" | "v3"];
    if (!key) throw new Error("RESULT_KEY_UNAVAILABLE");
    const result = openAiCreditResult({
      identity: {
        userId: USER_ID,
        idempotencyKey: row.idempotencyKey,
        requestSha256: row.requestSha256,
        providerResponseId: row.providerResponseId,
      },
      key,
      sealed: row,
    });
    const trimmed = result.text.trim();
    let parsed: Record<string, unknown> | null = null;
    let parseError: string | null = null;
    try {
      const value = JSON.parse(trimmed) as unknown;
      if (value && typeof value === "object" && !Array.isArray(value)) parsed = value as Record<string, unknown>;
      else parseError = "not_object";
    } catch (error) {
      parseError = error instanceof SyntaxError ? "syntax" : "unknown";
    }
    const count = (name: string) => Array.isArray(parsed?.[name]) ? parsed[name].length : null;
    console.log(JSON.stringify({
      sequence: reverseIndex + 1,
      at: row.createdAt.toISOString(),
      maximumUnits: row.maximumUnits.toString(),
      settledUnits: row.settledUnits.toString(),
      schemaName: result.metadata.schemaName,
      characters: result.text.length,
      bytes: Buffer.byteLength(result.text),
      startsWithObject: trimmed.startsWith("{"),
      endsWithObject: trimmed.endsWith("}"),
      parseError,
      kind: typeof parsed?.kind === "string" ? parsed.kind : null,
      edits: count("edits"),
      patches: count("patches"),
      reads: count("reads"),
      summaryCharacters: typeof parsed?.summary === "string" ? parsed.summary.length : null,
      inputTokens: result.usage?.inputTokens,
      outputTokens: result.usage?.outputTokens,
      reasoningTokens: result.usage?.reasoningOutputTokens,
    }));
  }

  const project = await db.buildProject.findUniqueOrThrow({
    where: {id: "cmx5gxu68000l84dlzui4kr4a"},
    include: {codeProject: true},
  });
  if (process.argv.includes("--repair-storage")) {
    if (!project.specification || project.stackId !== "tanstack-start-v1" ||
        project.codeProject.ownerId !== USER_ID || project.codeProject.currentVersion !== 3) {
      throw new Error("STORAGE_REPAIR_PRECONDITION_FAILED");
    }
    const workspace = project.codeProject.workspace as unknown as WorkspaceStateV2;
    const path = "src/context/CartContext.tsx";
    const current = listZoeEditableFiles(workspace, null).find(file => file.path === path)?.content;
    if (!current) throw new Error("STORAGE_REPAIR_SOURCE_MISSING");
    const unsafe = "} catch { localStorage.removeItem(STORAGE_KEY); }";
    const fixed = current.replace(unsafe,
      "} catch { /* Storage may be unavailable in a sandboxed preview. */ }");
    if (fixed === current || current.split(unsafe).length !== 2) {
      throw new Error("STORAGE_REPAIR_SOURCE_MISMATCH");
    }
    const proposal = prepareTanstackReviewedEdit({
      workspace, baseVersion:3, requestedPage:null,
      summary:"Keep the cart usable when browser storage is unavailable.",
      drafts:[{path,content:fixed,create:false}], fullyInspectedPaths:[path],
    });
    const outcome = await commitVerifiedTanstackReviewedEdit({
      userId:USER_ID,buildProjectId:project.id,workspace,edits:proposal.edits,
      specification:project.specification as never,sourceVersion:3,baseVersion:3,
      verificationId:"deterministic-maison-storage-repair",
    },{
      verify:verifyTanstackWorkerEditCandidate,
      persist:({workspace:next,baseVersion})=>saveBuildProjectSourceCommand({
        access:{userId:USER_ID,entitlements:[]},buildProjectId:project.id,
        baseVersion,workspace:next,writer:createPrismaBuildProjectSourceWriter(db),
      }),
    });
    console.log(JSON.stringify({repair:"storage",outcome:outcome.kind,
      sourceVersion:outcome.kind==="saved"?outcome.sourceVersion:null,
      verification:outcome.kind==="saved"?outcome.verification?.state??null:
        outcome.kind==="not-verified"?outcome.verification.state:null}));
    return;
  }
  if (process.argv.includes("--repair-navigation")) {
    if (!project.specification || project.stackId !== "tanstack-start-v1" ||
        project.codeProject.ownerId !== USER_ID || project.codeProject.currentVersion !== 4) {
      throw new Error("NAVIGATION_REPAIR_PRECONDITION_FAILED");
    }
    const workspace = project.codeProject.workspace as unknown as WorkspaceStateV2;
    const sources = new Map(workspace.nodes.flatMap(node => node.kind === "file" && !node.binary
      ? [[pathOf(workspace.nodes,node.id),node.content] as const] : []));
    const replace = (source:string, before:string, after:string) => {
      if (source.split(before).length !== 2) throw new Error("NAVIGATION_REPAIR_SOURCE_MISMATCH");
      return source.replace(before,after);
    };
    const changes = new Map<string,string>();
    let source = sources.get("src/layouts/SiteLayout.tsx")!;
    source = replace(source,'import { Outlet } from "@tanstack/react-router";',
      'import { Link, Outlet } from "@tanstack/react-router";');
    source = replace(source,'<a className="footer-wordmark" href="/">MAISON <em>LIVING</em></a>',
      '<Link className="footer-wordmark" to="/">MAISON <em>LIVING</em></Link>');
    changes.set("src/layouts/SiteLayout.tsx",source);

    source = sources.get("src/components/StoreHeader.tsx")!;
    source = replace(source,'<a href="/#collection">Collection</a><a href="/#story">Our story</a>',
      '<Link to="/" hash="collection">Collection</Link><Link to="/" hash="story">Our story</Link>');
    changes.set("src/components/StoreHeader.tsx",source);

    source = sources.get("src/routes/products.$productId.tsx")!;
    source = replace(source,'import { createFileRoute } from "@tanstack/react-router";',
      'import { Link, createFileRoute } from "@tanstack/react-router";');
    source = replace(source,'<a className="text-button" href="/#collection">Browse the collection →</a>',
      '<Link className="text-button" to="/" hash="collection">Browse the collection →</Link>');
    source = replace(source,'<a className="back-link" href="/#collection">← Back to the collection</a>',
      '<Link className="back-link" to="/" hash="collection">← Back to the collection</Link>');
    changes.set("src/routes/products.$productId.tsx",source);

    source = sources.get("src/routes/cart.tsx")!;
    source = replace(source,'import { createFileRoute } from "@tanstack/react-router";',
      'import { Link, createFileRoute } from "@tanstack/react-router";');
    source = replace(source,'<a className="button button-dark" href="/#collection">Explore the collection →</a>',
      '<Link className="button button-dark" to="/" hash="collection">Explore the collection →</Link>');
    source = replace(source,'<a href={`/products/${product.id}`}><img src={product.image} alt={product.name} /></a>',
      '<Link to="/products/$productId" params={{ productId: product.id }}><img src={product.image} alt={product.name} /></Link>');
    source = replace(source,'<a className="cart-product-name" href={`/products/${product.id}`}>{product.name}</a>',
      '<Link className="cart-product-name" to="/products/$productId" params={{ productId: product.id }}>{product.name}</Link>');
    source = replace(source,'<a className="button button-dark checkout-link" href="/checkout">Continue to checkout <span>→</span></a>',
      '<Link className="button button-dark checkout-link" to="/checkout">Continue to checkout <span>→</span></Link>');
    source = replace(source,'<a className="continue-shopping" href="/#collection">Continue shopping</a>',
      '<Link className="continue-shopping" to="/" hash="collection">Continue shopping</Link>');
    changes.set("src/routes/cart.tsx",source);

    source = sources.get("src/routes/checkout.tsx")!;
    source = replace(source,'import { createFileRoute } from "@tanstack/react-router";',
      'import { Link, createFileRoute } from "@tanstack/react-router";');
    source = replace(source,'<a className="button button-dark" href="/">Return to Maison Living</a>',
      '<Link className="button button-dark" to="/">Return to Maison Living</Link>');
    source = replace(source,'<a className="button button-dark" href="/#collection">Explore the collection →</a>',
      '<Link className="button button-dark" to="/" hash="collection">Explore the collection →</Link>');
    source = replace(source,'<a className="back-link" href="/cart">← Back to your bag</a>',
      '<Link className="back-link" to="/cart">← Back to your bag</Link>');
    changes.set("src/routes/checkout.tsx",source);

    const drafts=[...changes].map(([path,content])=>({path,content,create:false}));
    const proposal = prepareTanstackReviewedEdit({workspace,baseVersion:4,requestedPage:null,
      summary:"Keep all storefront navigation within the capability-scoped TanStack preview.",
      drafts,fullyInspectedPaths:[...changes.keys()]});
    const outcome = await commitVerifiedTanstackReviewedEdit({
      userId:USER_ID,buildProjectId:project.id,workspace,edits:proposal.edits,
      specification:project.specification as never,sourceVersion:4,baseVersion:4,
      verificationId:"deterministic-maison-navigation-repair",
    },{
      verify:verifyTanstackWorkerEditCandidate,
      persist:({workspace:next,baseVersion})=>saveBuildProjectSourceCommand({
        access:{userId:USER_ID,entitlements:[]},buildProjectId:project.id,
        baseVersion,workspace:next,writer:createPrismaBuildProjectSourceWriter(db),
      }),
    });
    console.log(JSON.stringify({repair:"navigation",outcome:outcome.kind,
      sourceVersion:outcome.kind==="saved"?outcome.sourceVersion:null,
      verification:outcome.kind==="saved"?outcome.verification?.state??null:
        outcome.kind==="not-verified"?outcome.verification.state:null}));
    return;
  }
  const agentRows = rows.filter(row => row.maximumUnits === 2139n).slice(0, 12).reverse();
  const outputs = agentRows.map(row => {
    const key = ring.keys[row.keyId as "v1" | "v2" | "v3"];
    if (!key) throw new Error("RESULT_KEY_UNAVAILABLE");
    return openAiCreditResult({
      identity: {userId: USER_ID, idempotencyKey: row.idempotencyKey,
        requestSha256: row.requestSha256, providerResponseId: row.providerResponseId},
      key, sealed: row,
    });
  });
  const validationCodes: string[] = [];
  let candidateShape: Array<{path:string;create:boolean;characters:number;sourcePolicyAccepted:boolean}> = [];
  let generated = 0;
  let reviewedProposal: ReturnType<typeof prepareTanstackReviewedEdit> | null = null;
  try {
    const result = await runZoeProjectAgent({
      workspace: project.codeProject.workspace as unknown as WorkspaceStateV2,
      userRequest: "[recorded request omitted]",
      conversation: [],
      project: {title: project.codeProject.title, stackId: project.stackId,
        sourceVersion: project.codeProject.currentVersion, activePath: project.codeProject.activePath},
      system: "[recorded system policy omitted]",
      generate: async (_request, stepIndex) => {
        if (stepIndex !== generated || !outputs[generated]) throw new Error("REPLAY_SEQUENCE_MISMATCH");
        return outputs[generated++]!;
      },
      validateCandidate: candidate => {
        candidateShape = candidate.edits.map(edit => ({path:edit.path,create:edit.create,
          characters:edit.content.length,sourcePolicyAccepted:edit.create
            ? isTanstackCreatableSource(edit.path,edit.content) : true}));
        try {
          prepareTanstackReviewedEdit({workspace:project.codeProject.workspace as unknown as WorkspaceStateV2,
            baseVersion:project.codeProject.currentVersion,requestedPage:null,summary:candidate.summary,
            drafts:candidate.edits,fullyInspectedPaths:candidate.fullyReadPaths});
          return null;
        } catch (error) {
          if (error instanceof ZoeEditInputError || error instanceof BuildWorkspaceMutationError) {
            validationCodes.push(error.code);
            return error.code;
          }
          throw error;
        }
      },
    });
    const parsed = JSON.parse(result.text) as {summary:string;edits:Array<{path:string;content:string;create:boolean}>};
    reviewedProposal = prepareTanstackReviewedEdit({
      workspace:project.codeProject.workspace as unknown as WorkspaceStateV2,
      baseVersion:project.codeProject.currentVersion,requestedPage:null,summary:parsed.summary,
      drafts:parsed.edits,fullyInspectedPaths:result.fullyReadPaths,
    });
    console.log(JSON.stringify({replay:"completed",generated,resultSteps:result.steps,
      proposalCharacters:result.text.length,validationCodes,candidateShape}));
  } catch (error) {
    console.log(JSON.stringify({replay:"failed",generated,
      code:error instanceof ZoeProjectAgentError?error.code:"unexpected",
      progress:error instanceof ZoeProjectAgentError?error.progress:null,validationCodes,candidateShape}));
  }
  const save = process.argv.includes("--save");
  if (process.argv.includes("--verify") && !save) {
    if (!reviewedProposal || !project.specification || project.stackId !== "tanstack-start-v1") {
      throw new Error("REPLAY_PROPOSAL_UNAVAILABLE");
    }
    const verification = await verifyTanstackWorkerEditCandidate({
      userId:USER_ID,buildProjectId:project.id,
      workspace:project.codeProject.workspace as unknown as WorkspaceStateV2,
      edits:reviewedProposal.edits,specification:project.specification as never,
      sourceVersion:project.codeProject.currentVersion,
      verificationId:"deterministic-maison-replay",
    });
    console.log(JSON.stringify({verification:verification.state,reason:verification.reason,
      sourceVersion:verification.sourceVersion,hasSnapshot:Boolean(verification.snapshotSha256),
      hasArtifact:Boolean(verification.artifactSha256),browser:verification.browser,
      diagnosticStage:verification.buildDiagnostic?.stage ?? null}));
  }
  if (save) {
    if (!reviewedProposal || !project.specification || project.stackId !== "tanstack-start-v1" ||
        project.codeProject.ownerId !== USER_ID || project.codeProject.currentVersion !== 2) {
      throw new Error("REPLAY_SAVE_PRECONDITION_FAILED");
    }
    const outcome = await commitVerifiedTanstackReviewedEdit({
      userId:USER_ID,buildProjectId:project.id,
      workspace:project.codeProject.workspace as unknown as WorkspaceStateV2,
      edits:reviewedProposal.edits,specification:project.specification as never,
      sourceVersion:project.codeProject.currentVersion,baseVersion:2,
      verificationId:"deterministic-maison-save",
    },{
      verify:verifyTanstackWorkerEditCandidate,
      persist:({workspace,baseVersion})=>saveBuildProjectSourceCommand({
        access:{userId:USER_ID,entitlements:[]},buildProjectId:project.id,
        baseVersion,workspace,writer:createPrismaBuildProjectSourceWriter(db),
      }),
    });
    console.log(JSON.stringify({save:outcome.kind,
      sourceVersion:outcome.kind==="saved"?outcome.sourceVersion:null,
      verification:outcome.kind==="saved"?outcome.verification?.state??null:
        outcome.kind==="not-verified"?outcome.verification.state:null}));
  }
 } finally {
   await db.$disconnect();
 }
}

main().catch((error: unknown) => {
  console.error("METERED_AGENT_RESULT_INSPECTION_FAILED", error instanceof Error
    ? {name:error.name,message:error.message} : {name:"UnknownError"});
  process.exitCode = 1;
});
