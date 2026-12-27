"use client";
import {isWorkingPreviewCursor} from "@zoeskoul/build-executor-contracts";


import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import { registeredTanstackWorkspaceRoutes } from "@/lib/build/tanstackPreviewPageCatalog";
import { useReactDevelopmentPreview } from "./useReactDevelopmentPreview";
import { useSharedPreviewDependencyPreparation } from "./useSharedPreviewDependencyPreparation";

/** One editor-owned preview engine. Dependency preparation gates saved-source admission. */
export function useProjectDevelopmentPreview(input: Readonly<{
  enabled: boolean;
  buildProjectId: string;
  sourceVersion: number;
  workspace: WorkspaceStateV2;
  allowDependencyBootstrap: boolean;
  sourceAdoptionPending?: boolean;
  thumbnailPaused?: boolean;
  thumbnailsEnabled?: boolean;
  renewalPaused?: () => boolean;
  maintenancePaused?: () => boolean;
  onDevelopmentError?: (sourceVersion:number, kind?: "vite" | "startup")=>void;
  onPreviewDocumentReady?: (sourceVersion: number) => void;
  restoredDependencyPinned?: boolean;
  onSourceConflict?: (attemptedSourceVersion: number) => Promise<boolean>;
  /** Called ONLY after a verified server dependency-bootstrap success. */
  onDependencyPrepared?: (attemptedSourceVersion: number) => Promise<boolean>;
}>) : ReturnType<typeof useReactDevelopmentPreview> {
  const working=isWorkingPreviewCursor(input.sourceVersion);
  const preparation = useSharedPreviewDependencyPreparation(input);
  const development = useReactDevelopmentPreview({
    enabled: input.enabled && !preparation.blocked,
    buildProjectId: input.buildProjectId,
    sourceVersion: input.sourceVersion,
    savedSourceReady: !input.sourceAdoptionPending&&(working||input.allowDependencyBootstrap),
    thumbnailsEnabled: input.thumbnailsEnabled,
    thumbnailPaused: input.thumbnailPaused,
    renewalPaused: input.renewalPaused,
    maintenancePaused: input.maintenancePaused,
    onDevelopmentError: input.onDevelopmentError,
    onPreviewDocumentReady: input.onPreviewDocumentReady,
    workspace: input.workspace,
    restoredDependencyPinned: input.restoredDependencyPinned,
    onSourceConflict: input.onSourceConflict,
    onDependencyPrepared: input.onDependencyPrepared,
  });
  if (preparation.blocked) return {src:null,state:preparation.state,message:preparation.message,
    revision:0,confirmedSourceVersion:null,attemptedSourceVersion:input.sourceVersion,
    runtimeMode:"native",routes:registeredTanstackWorkspaceRoutes(input.workspace),
    onRetry:preparation.retry,retryLabel:preparation.retryLabel};
  return development;
}
