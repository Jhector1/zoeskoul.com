import "server-only";

import { randomBytes } from "node:crypto";
import type { PrismaClient } from "@zoeskoul/db";
import { productionHostedScope } from "../authority/hostedProductionPolicy";

import {HOSTED_DEV_DOMAIN,HostedHostnameError,hostedTitleLabel,isValidReservation} from "@zoeskoul/hosting-core/reservation";
export * from "@zoeskoul/hosting-core/reservation";
function retryable(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error
    && (error.code === "P2002" || error.code === "P2034");
}

/**
 * Call only with the authenticated server-side owner id, never a client-supplied
 * owner id. The database uniqueness constraints arbitrate concurrent allocations.
 * Reservations are not deployments and must never be treated as proof of hosting.
 * No API, public lookup, activation or release mutation is exposed by this module.
 */
export async function reserveHostedHostname(client: PrismaClient, input: Readonly<{
  ownerId: string; buildProjectId: string;
}>): Promise<string> {
  const production=productionHostedScope(input.buildProjectId,input.ownerId,process.env);
  if (production?.ownerId!==input.ownerId) {
    throw new HostedHostnameError("DISABLED");
  }
  if (!input.ownerId || !input.buildProjectId) throw new HostedHostnameError("NOT_FOUND");
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      return await client.$transaction(async tx => {
        const project = await tx.buildProject.findFirst({
          where: { id: input.buildProjectId, status: { not: "archived" },
            stackId: "tanstack-start-v1", codeProject: { ownerId: input.ownerId, archivedAt: null } },
          select: { id: true, codeProject: { select: { title: true } } },
        });
        if (!project) throw new HostedHostnameError("NOT_FOUND");
        const existing = await tx.buildHostedHostname.findUnique({
          where: { buildProjectId: project.id }, select: { hostname: true },
        });
        if (existing) {
          if (!isValidReservation(existing.hostname)) throw new HostedHostnameError("INVALID_RESERVATION");
          return existing.hostname;
        }
        const preferred = attempt === 0 ? hostedTitleLabel(project.codeProject.title) : null;
        const label = preferred ?? `site-${randomBytes(12).toString("hex")}`;
        const hostname = `${label}.${HOSTED_DEV_DOMAIN}`;
        const reserved = await tx.buildHostedHostname.create({
          data: { hostname, buildProjectId: project.id }, select: { hostname: true },
        });
        return reserved.hostname;
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      if (!retryable(error)) throw error;
      // Retry in a fresh transaction. Another request may already have won the
      // project reservation, or another project may own the preferred label.
    }
  }
  throw new HostedHostnameError("ALLOCATION_BUSY");
}
