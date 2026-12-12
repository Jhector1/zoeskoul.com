import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

function read(relative: string) {
  return readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
}

describe("ZoeBuild source-write persistence ownership", () => {
  it("owner-scopes BuildProject and reuses the canonical CodeProject writer", () => {
    const source = read("./saveBuildProjectSource.ts");

    expect(source).toContain("client.$transaction(async (tx) =>");
    expect(source).toContain("tx.buildProject.findFirst");
    expect(source).toContain("ownerId: userId");
    expect(source).toContain("archivedAt: null");
    expect(source).toContain("saveCodeProjectInTransaction(tx");
    // Ordinary manual source saves retain canonical history by default.
    // Only the narrowly scoped history switch/auto-recovery callers opt out.
    expect(source).toContain("options: ManagedSourceWriterOptions = {}");
    const managedWriter = read("./managedBinarySourceWriter.ts");
    expect(managedWriter).toContain("export type ManagedSourceWriterOptions = Readonly<");
    expect(managedWriter).toContain("createRevision?:boolean");
    expect(managedWriter).toContain("verifiedManagedVariants?:readonly VerifiedManagedVariantNode[]");
    expect(source).toContain("Managed catalog selection cannot fall back to inline source storage.");
    expect(source).toContain("createRevision: options.createRevision ?? true");
    expect(source).toContain("baseVersion: input.baseVersion");

    expect(source).not.toContain("tx.codeProject.update");
    expect(source).not.toContain("tx.codeProjectRevision.create");
  });

  it("maps canonical project conflicts into the Build domain", () => {
    const source = read("./saveBuildProjectSource.ts");

    expect(source).toContain("error instanceof ProjectVersionConflictError");
    expect(source).toContain("new BuildSourceConflictError");
  });
});

it("checks standalone proof before either canonical writer may preserve a new signed lock",()=>{
 const inline=read("./saveBuildProjectSource.ts"),managed=read("./managedBinarySourceWriter.ts"),port=read("./prismaManagedBinaryPort.ts");
 expect(inline).toContain("assertStandalonePromotionWorkspace");expect(managed).toContain("assertStandalonePromotionWorkspace");
 expect(inline.indexOf("assertStandalonePromotionWorkspace")).toBeLessThan(inline.indexOf("const workspace = !options.agentCommit?.standalonePromotion"));
 expect(managed.indexOf("assertStandalonePromotionWorkspace")).toBeLessThan(managed.indexOf("const workspace = (trustedDependencyMode||options.agentCommit?.standalonePromotion||options.agentCommit?.initialWorkerPromotion)"));
 expect(port.indexOf("await lockAgentCommitExecution")).toBeLessThan(port.indexOf("await tx.codeProject.updateMany"));
 expect(port.indexOf("await recordAgentCommitOutcome")).toBeGreaterThan(port.indexOf("await tx.codeProjectRevision.create"));
});
