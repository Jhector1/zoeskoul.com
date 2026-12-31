-- Provision a new non-owner principal separately. Supply its name as -v runtime_role=...
BEGIN;
GRANT USAGE ON SCHEMA public TO :"runtime_role";
GRANT SELECT ON "ZoeAiWorkspaceAccess","ZoeAiAuthorizedProject","ZoeAiActiveGrant","ZoeAiBoundRequest","ZoeAiFundedMedia","ZoeAiPrivateImage" TO :"runtime_role";
GRANT SELECT,INSERT,UPDATE ON "ZoeAiAttempt" TO :"runtime_role";
GRANT SELECT,INSERT,DELETE ON "ZoeAiFrame","ZoeAiNonce" TO :"runtime_role";
COMMIT;
