-- Additive only. Existing drafts are not inferred to be committed from a newer head.
ALTER TABLE "ZoeBuildAgentCheckpoint" ADD COLUMN "commitOutcome" JSONB;
ALTER TABLE "ZoeBuildAgentCheckpoint" ADD CONSTRAINT "zoebuild_agent_commit_outcome_shape" CHECK (
  "commitOutcome" IS NULL OR (phase = 'proposal-ready' AND jsonb_typeof("commitOutcome") = 'object')
);
