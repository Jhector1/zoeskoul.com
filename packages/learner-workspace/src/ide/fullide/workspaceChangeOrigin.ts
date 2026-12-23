import {workspaceComparisonKeysEqual,type WorkspaceComparisonKey} from "./workspaceComparisonKey";

export type FullIdeWorkspaceChangeOrigin = "user" | "sync";

export type PendingUserWorkspaceMutation = {
  beforeKey: WorkspaceComparisonKey;
  token: number;
};

export function resolveFullIdeWorkspaceChangeOrigin(args: {
  pending: PendingUserWorkspaceMutation | null;
  currentKey: WorkspaceComparisonKey;
}): {
  origin: FullIdeWorkspaceChangeOrigin;
  consumePending: boolean;
} {
  if (args.pending && !workspaceComparisonKeysEqual(args.pending.beforeKey,args.currentKey)) {
    return {
      origin: "user",
      consumePending: true,
    };
  }

  return {
    origin: "sync",
    consumePending: false,
  };
}
