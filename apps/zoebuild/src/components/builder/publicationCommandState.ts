export type PublicationCommandStatus = "queued" | "running" | "succeeded" | "failed" | "canceled";

/** A terminal command alone does not block a new publication. Pending operations are checked separately. */
export function publicationCommandInProgress(status: PublicationCommandStatus | undefined): boolean {
  return status === "queued" || status === "running";
}

/** Describe the attempt independently of the last committed release.
 * A committed selection is not a public HTTPS health check. */
export function publicationAttemptMessage(input: Readonly<{
  status: PublicationCommandStatus | undefined;
  pending: boolean;
  supersessionAvailable: boolean;
  hasActive: boolean;
}>): string | null {
  if (publicationCommandInProgress(input.status)) return "Publication in progress.";
  if (input.pending) return input.supersessionAvailable
    ? "A newer saved revision can replace this pending attempt."
    : "Publication needs recovery before another release can start.";
  if (input.status === "failed") return input.hasActive
    ? "The latest publication was not confirmed. A committed release remains recorded."
    : "Publication was not confirmed. Check the status before retrying.";
  if (input.status === "canceled") return "Publication canceled.";
  if (input.status === "succeeded") return "Deployment committed. Verify public access separately.";
  return null;
}
