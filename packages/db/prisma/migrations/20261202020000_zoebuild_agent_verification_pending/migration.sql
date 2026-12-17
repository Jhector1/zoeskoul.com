-- Preserve the exact unverified candidate before starting an isolated build.
-- A build result changes phase at the same model ordinal; source and ledger are untouched.
ALTER TABLE "ZoeBuildAgentCheckpoint"
  DROP CONSTRAINT "ZoeBuildAgentCheckpoint_phase_check",
  ADD CONSTRAINT "ZoeBuildAgentCheckpoint_phase_check"
    CHECK ("phase" IN ('working','verification-pending','proposal-ready'));
