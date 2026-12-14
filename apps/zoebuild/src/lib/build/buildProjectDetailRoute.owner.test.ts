import { fileURLToPath as ownerTestFileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const routePath = resolve(
  ownerTestFileURLToPath(new URL("../../../../../", import.meta.url)),
  "apps/zoebuild/src/app/api/build/projects/[buildProjectId]/route.ts",
);

describe("ZoeBuild project-detail HTTP boundary", () => {
  it("authorizes before owner-scoped persistence and returns 404 for missing access", () => {
    const source = readFileSync(routePath, "utf8");

    expect(source).toContain("loadCurrentBuildAccessSnapshot()");
    expect(source).toContain("getBuildProjectCommand({");
    expect(source).toContain("createPrismaBuildProjectReader(prisma,{allowUncommitted:true})");
    expect(source).toContain('"BUILD_PROJECT_NOT_FOUND"');
    expect(source).not.toContain("prisma.buildProject.findFirst");
    expect(source).not.toContain("prisma.codeProject.find");
  });

  it("keeps GET read-only and exposes only guarded owner deletion", () => {
    const source = readFileSync(routePath, "utf8");

    expect(source).toContain("export async function GET");
    expect(source).toContain("export async function DELETE");
    expect(source).toContain("export async function PATCH");
    expect(source).toContain("updateOwnedProjectMetadata");
    expect(source).toContain("ownerId:access.userId");
    expect(source).toContain("enforceSameOriginPost(req)");
    expect(source).toContain("BUILD_METADATA_CONFLICT");
    expect(source).toContain("BUILD_PROJECT_BUSY");
    expect(source).not.toContain("export async function POST");
    expect(source).not.toContain("export async function PUT");

    // DELETE must not use browser-supplied owner identifiers or bypass the
    // owner-scoped, transactional deletion service.
    expect(source).toContain("enforceSameOriginPost(req)");
    expect(source).toContain("loadCurrentBuildAccessSnapshot(req, { requireAuthority: true })");
    expect(source).toContain("rateLimit(");
    expect(source).toContain("confirmTitle");
    // The final owner-scoped delete now consumes the same validated input
    // that passed read-only preflight; it is not an inline object literal.
    expect(source).toContain("await requestOwnedProjectDeletion(prisma,{ownerId:access.userId,buildProjectId");
    expect(source).toContain("await readOwnedProjectDeletion(prisma,access.userId,buildProjectId)");
    expect(source).not.toContain("drainTrustedReactProjectPreviewsAtRunner");
    expect(source).toContain("BuildProjectDeleteBlockedError");
    expect(source).not.toContain("prisma.buildProject.delete({");
  });
});
