import { AsyncLocalStorage } from "node:async_hooks";
import type { ApplicationScope, PaymentTarget } from "@zoeskoul/provider-contracts";
import { check } from "../security";

export type StandaloneRelease = { scope: ApplicationScope; hostname: string; artifactHash: string };
const release = new AsyncLocalStorage<StandaloneRelease>();
// Enter only from a verified application command, the configured outbox or
// an interactive owner flow. Never accept a release pin from a request.
export function withRelease<T>(
  row: { scope: ApplicationScope; endpoint: string; standaloneArtifact?: string },
  work: () => Promise<T>,
) {
  if (row.standaloneArtifact === undefined) return work();
  return release.run(
    { scope: row.scope, hostname: new URL(row.endpoint).hostname, artifactHash: row.standaloneArtifact },
    work,
  );
}
export function standaloneRelease(t: PaymentTarget) {
  const pin = release.getStore();
  if (pin) {
    const s = pin.scope;
    check(s.storeId === t.storeId && s.deploymentId === t.deploymentId && s.projectId === t.projectId);
  }
  return pin;
}
