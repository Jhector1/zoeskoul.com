import type { Request, RequestHandler, Response } from "express";
import { ZoebuildPreviewMaintenanceError } from "../services/build/zoebuildPreviewAdmission.js";
import { tryReserveZoeBuildProductionBody } from "../services/build/zoeBuildBuildCapacity.js";

// Both Express parsers complete through next(), including errors and aborted
// uploads. Do not release the permit merely because the peer disconnected:
// parsing or a dispatched build may still be retaining the source bytes.
function parse(parser: RequestHandler, req: Request, res: Response): Promise<void> {
  return new Promise((resolve, reject) => {
    parser(req, res, error => error ? reject(error) : resolve());
  });
}

/** Exact production-build route only; auth and detached admission precede it. */
export function withProductionBodyAdmission(
  json: RequestHandler,
  raw: RequestHandler,
  execute: RequestHandler,
): RequestHandler {
  return async (req, res, next) => {
    let release: (() => void) | null;
    try {
      release = tryReserveZoeBuildProductionBody();
    } catch (error) {
      if (!(error instanceof ZoebuildPreviewMaintenanceError)) { next(error); return; }
      res.setHeader("Retry-After", "30");
      return res.status(503).json({ok:false, code:"PREVIEW_MAINTENANCE"});
    }
    if (!release) {
      res.setHeader("Retry-After", "30");
      return res.status(429).json({ok:false, code:"ZOEBUILD_BUILD_CAPACITY_EXHAUSTED"});
    }
    try {
      await parse(json, req, res);
      if (req.aborted || res.destroyed) return;
      await parse(raw, req, res);
      if (req.aborted || res.destroyed) return;
      // The production handler owns its existing execution admission and
      // durable result journal. Await it even if the HTTP peer disconnects.
      await execute(req, res, next);
    } catch (error) {
      next(error);
    } finally {
      req.body = undefined;
      release();
    }
  };
}
