export type PublicationCommandStatus = "queued" | "running" | "succeeded" | "failed" | "canceled";

/** A terminal command alone does not block a new publication. Pending operations are checked separately. */
export function publicationCommandInProgress(status: PublicationCommandStatus | undefined): boolean {
  return status === "queued" || status === "running";
}
