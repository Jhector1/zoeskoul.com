import type { RequestHandler } from "express";
import { interactiveRunReqSchema } from "@zoeskoul/code-contracts";
import { startDockerSession } from "../services/docker/startDockerSession.js";
import { getRequiredActorKey } from "../middleware/serviceAuth.js";
import { LEARNING_RELEASE_MAINTENANCE } from "../services/sessions/learningReleaseAdmission.js";
import { inspectLearningLabRequest } from "../services/execution/learningLabMode.js";

export function statusForError(message: string) {
  if (message === LEARNING_RELEASE_MAINTENANCE) return 503;
  if (message === "Unauthorized") return 401;
  if (message === "Administrative learning labs are disabled.") return 403;
  if (message === "Administrative learning lab isolation is not configured.") return 503;
  if (message.includes("Too many") || message.includes("Runner is busy"))
    return 429;
  if (
    message.includes("Workspace limit") ||
    message.includes("Unsafe path") ||
    message.includes("Unsafe cwd") ||
    message.includes("Unsupported file type") ||
    message.includes("Duplicate path")
  ) {
    return 400;
  }
  if (
    message.includes("disk is low") ||
    message.includes("workspace root is over quota")
  )
    return 503;
  return 500;
}

export const startSessionRoute: RequestHandler = async (req, res) => {
  try {
    const actorKey = getRequiredActorKey(req);
    // Guard the raw payload before Zod strips unknown privilege fields.
    // Client metadata is never sufficient to authorize host-side privilege.
    const labDecision = inspectLearningLabRequest(req.body);
    if (!labDecision.ok) {
      return res.status(labDecision.status).json({ ok: false, error: labDecision.error });
    }
    const parsed = interactiveRunReqSchema.parse(req.body);

    /**
     * Some deployed @zoeskoul/code-contracts builds predate shell cwd support.
     * Zod strips unknown keys by default, so a valid browser payload like
     * `{ kind: "shell", cwd: "/workspace/park-terminal-map" }` can arrive here
     * with cwd missing after parse. Preserve the authored cwd at the runner edge
     * so terminal-workspace project steps open in their manifest directory.
     */
    const raw = req.body as Record<string, unknown>;
    const rawCwd = typeof raw?.cwd === "string" ? raw.cwd.trim() : "";
    const rawWorkspaceKey =
      typeof raw?.workspaceKey === "string" ? raw.workspaceKey.trim() : "";
    const rawClientHostKey =
      typeof raw?.clientHostKey === "string" ? raw.clientHostKey.trim().slice(0, 500) : "";
    const rawClientOwnerKey =
      typeof raw?.clientOwnerKey === "string" ? raw.clientOwnerKey.trim().slice(0, 500) : "";
    const rawClientWorkspaceKey =
      typeof raw?.clientWorkspaceKey === "string"
        ? raw.clientWorkspaceKey.trim().slice(0, 500)
        : "";
    const rawForceNew = raw?.forceNew === true;
    const body =
      parsed.kind === "shell"
        ? {
            ...parsed,
            ...(rawCwd ? { cwd: rawCwd } : {}),
            ...(rawWorkspaceKey ? { workspaceKey: rawWorkspaceKey } : {}),
            ...(rawClientHostKey ? { clientHostKey: rawClientHostKey } : {}),
            ...(rawClientOwnerKey ? { clientOwnerKey: rawClientOwnerKey } : {}),
            ...(rawClientWorkspaceKey
              ? { clientWorkspaceKey: rawClientWorkspaceKey }
              : {}),
            ...(rawForceNew ? { forceNew: true } : {}),
          }
        : parsed;

    const out = await startDockerSession(body, actorKey);

    if (out.ok) {
      return res.status(200).json(out);
    }

    return res.status(statusForError(out.error)).json(out);
  } catch (e: any) {
    const message = e?.message ?? "Failed to start session.";

    return res.status(statusForError(message)).json({
      ok: false,
      error: message,
    });
  }
};
