import type { IdeProductWorkspaceConfig } from "./workspacePolicy";

/** Product identity is an application boundary, never a user-controlled setting. */
export type IdeProductId = "zoeskoul" | "zoebuild";

const ZOESKOUL_WORKSPACE: IdeProductWorkspaceConfig = {
  guest: {
    webSql: { canCreateFiles:false, canCreateFolders:false, canRenameNodes:false, canDeleteNodes:false, canMoveNodes:false, canUploadFiles:false, canUploadBinaryFiles:false, maxImportFiles:0, maxUploadFileBytes:0, maxWorkspaceBytes:512*1024, maxNodes:3, maxFiles:3, maxDepth:1, maxFileContentBytes:256*1024, maxStdinBytes:16*1024 },
    default: { canCreateFiles:false, canCreateFolders:false, canRenameNodes:false, canDeleteNodes:false, canMoveNodes:false, canUploadFiles:false, canUploadBinaryFiles:false, maxImportFiles:0, maxUploadFileBytes:0, maxWorkspaceBytes:256*1024, maxNodes:1, maxFiles:1, maxDepth:1, maxFileContentBytes:256*1024, maxStdinBytes:16*1024 },
  },
  singleFile: { canCreateFiles:true, canCreateFolders:false, canRenameNodes:true, canDeleteNodes:false, canMoveNodes:false, canUploadFiles:true, canUploadBinaryFiles:false, maxImportFiles:1, maxUploadFileBytes:5*1024*1024, maxWorkspaceBytes:5*1024*1024, maxNodes:1, maxFiles:1, maxDepth:1, maxFileContentBytes:512*1024, maxStdinBytes:32*1024 },
  multiFile: { canCreateFiles:true, canCreateFolders:true, canRenameNodes:true, canDeleteNodes:true, canMoveNodes:true, canUploadFiles:true, canUploadBinaryFiles:true, maxImportFiles:20, maxUploadFileBytes:5*1024*1024, maxWorkspaceBytes:8*1024*1024, maxNodes:250, maxFiles:150, maxDepth:8, maxFileContentBytes:1024*1024, maxStdinBytes:64*1024 },
};

export { ZOEBUILD_PROJECT_LIMITS } from "@zoeskoul/build-executor-contracts";
import { ZOEBUILD_PROJECT_LIMITS } from "@zoeskoul/build-executor-contracts";

/** ZoeBuild gets independent, larger source-workspace budgets. */
const ZOEBUILD_WORKSPACE: IdeProductWorkspaceConfig = {
  guest: {
    default: { canCreateFiles:false, canCreateFolders:false, canRenameNodes:false, canDeleteNodes:false, canMoveNodes:false, canUploadFiles:false, canUploadBinaryFiles:false, maxImportFiles:0, maxUploadFileBytes:0, ...ZOEBUILD_PROJECT_LIMITS.guestWorkspace },
  },
  singleFile: { canCreateFiles:true, canCreateFolders:false, canRenameNodes:true, canDeleteNodes:false, canMoveNodes:false, canUploadFiles:true, canUploadBinaryFiles:true, ...ZOEBUILD_PROJECT_LIMITS.singleFileWorkspace },
  multiFile: { canCreateFiles:true, canCreateFolders:true, canRenameNodes:true, canDeleteNodes:true, canMoveNodes:true, canUploadFiles:true, canUploadBinaryFiles:true, maxImportFiles:ZOEBUILD_PROJECT_LIMITS.maxImportFiles, maxUploadFileBytes:ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes, maxWorkspaceBytes:ZOEBUILD_PROJECT_LIMITS.maxWorkspaceBytes, maxNodes:ZOEBUILD_PROJECT_LIMITS.maxNodes, maxFiles:ZOEBUILD_PROJECT_LIMITS.maxFiles, maxDepth:ZOEBUILD_PROJECT_LIMITS.maxDepth, maxFileContentBytes:ZOEBUILD_PROJECT_LIMITS.maxTextFileBytes, maxStdinBytes:ZOEBUILD_PROJECT_LIMITS.maxStdinBytes },
};

export const IDE_PRODUCT_CONFIGS: Readonly<Record<IdeProductId, IdeProductWorkspaceConfig>> = Object.freeze({
  zoeskoul: ZOESKOUL_WORKSPACE,
  zoebuild: ZOEBUILD_WORKSPACE,
});

export function getIdeProductWorkspaceConfig(productId: IdeProductId | undefined): IdeProductWorkspaceConfig {
  if (productId !== "zoeskoul" && productId !== "zoebuild") {
    throw new Error("IDE product identity must be configured explicitly.");
  }
  return IDE_PRODUCT_CONFIGS[productId];
}
