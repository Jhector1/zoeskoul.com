import type { RequestHandler } from "express";
import { getRequiredActorKey } from "../middleware/serviceAuth.js";
import {
  drainTanstackProjectPreviews,
  releaseTanstackProjectPreviewDrain,
} from "../services/build/tanstackPreviewProjectDrain.js";

function input(reqBody: unknown, release: boolean): { buildProjectId: string; drainId?: string; deletionOperationId?: string } | null {
  if (typeof reqBody !== "object" || reqBody === null || Array.isArray(reqBody)) return null;
  const body = reqBody as Record<string, unknown>;
  const expected = release ? ["buildProjectId", "drainId"] :
    Object.hasOwn(body,"deletionOperationId") ? ["buildProjectId","deletionOperationId"] : ["buildProjectId"];
  if (Object.keys(body).length !== expected.length ||
      Object.keys(body).some(key => !expected.includes(key))) return null;
  if (typeof body.buildProjectId !== "string" ||
      !/^[a-zA-Z0-9_-]{5,128}$/.test(body.buildProjectId)) return null;
  if (release && (typeof body.drainId !== "string" ||
      !/^drain_[a-f0-9-]{36}$/.test(body.drainId))) return null;
  if (!release && Object.hasOwn(body,"deletionOperationId") &&
      (typeof body.deletionOperationId !== "string" ||
       !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(body.deletionOperationId))) return null;
  return { buildProjectId: body.buildProjectId, drainId: release ? body.drainId as string : undefined,
    deletionOperationId: !release && typeof body.deletionOperationId === "string" ? body.deletionOperationId : undefined };
}

export const drainBuildProjectPreviewsRoute: RequestHandler = async (req, res) => {
  try {
    const actorKey = getRequiredActorKey(req);
    const validated = input(req.body, false);
    if (!validated) return res.status(400).json({ ok: false, error: "Invalid project." });
    if (validated.deletionOperationId && !/^u:[a-f0-9]{64}$/.test(actorKey)) return res.status(403).json({ok:false,error:"Forbidden."});
    const result = await drainTanstackProjectPreviews({ ownerKey: actorKey, buildProjectId: validated.buildProjectId,
      deletionOperationId: validated.deletionOperationId });
    return res.status(200).json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Preview cleanup unavailable.";
    const conflict = message.includes("in progress");
    return res.status(conflict ? 409 : 503).json({ ok: false, error: conflict ? message : "Preview cleanup unavailable." });
  }
};

export const releaseBuildProjectPreviewDrainRoute: RequestHandler = async (req, res) => {
  try {
    const actorKey = getRequiredActorKey(req);
    const validated = input(req.body, true);
    if (!validated?.drainId) return res.status(400).json({ ok: false, error: "Invalid release." });
    const released = releaseTanstackProjectPreviewDrain({
      ownerKey: actorKey, buildProjectId: validated.buildProjectId, drainId: validated.drainId,
    });
    return res.status(released ? 200 : 409).json({ ok: released });
  } catch {
    return res.status(403).json({ ok: false, error: "Forbidden." });
  }
};
