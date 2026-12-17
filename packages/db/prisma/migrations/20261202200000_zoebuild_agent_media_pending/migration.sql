-- An image-provider intent is durable before dispatch. Normal working-state
-- advancement cannot skip a pending media operation. No data rewrite.
ALTER TABLE "ZoeBuildAgentCheckpoint"
  DROP CONSTRAINT "ZoeBuildAgentCheckpoint_phase_check",
  ADD CONSTRAINT "ZoeBuildAgentCheckpoint_phase_check"
    CHECK ("phase" IN ('working','media-pending','verification-pending','proposal-ready'));
