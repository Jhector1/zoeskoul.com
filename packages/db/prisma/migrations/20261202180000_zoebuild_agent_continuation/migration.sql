-- The paid execution slice is bounded by the server, not a lifetime task limit.
-- Preserve existing encrypted drafts, ordinals, and all credit ledger rows.
ALTER TABLE "ZoeBuildAgentCheckpoint"
  DROP CONSTRAINT "ZoeBuildAgentCheckpoint_nextStep_check",
  ADD CONSTRAINT "ZoeBuildAgentCheckpoint_nextStep_check" CHECK ("nextStep" >= 0);
