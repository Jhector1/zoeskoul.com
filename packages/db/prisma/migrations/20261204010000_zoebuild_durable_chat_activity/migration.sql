BEGIN;
-- Extend the existing owner-scoped transcript, not a second event table.
ALTER TABLE "ZoeBuildChatMessage" DROP CONSTRAINT "ZoeBuildChatMessage_role_check";
ALTER TABLE "ZoeBuildChatMessage" ADD CONSTRAINT "ZoeBuildChatMessage_role_check"
  CHECK ("role" IN ('user', 'assistant', 'activity'));
COMMIT;
