-- Child dispatches only. Financial and product history stay in their original tables.
CREATE TABLE "ZoeAiAttempt" (
  id text PRIMARY KEY, scope text NOT NULL, fingerprint text NOT NULL,
  tenant text NOT NULL, product text NOT NULL, lane text NOT NULL, provider text NOT NULL,
  state text NOT NULL CHECK (state IN ('pending','running','cancelling','cancelled','failed','interrupted','completed')),
  payload text, cursor integer NOT NULL DEFAULT 0,
  created timestamptz NOT NULL DEFAULT now(), started timestamptz,
  deadline timestamptz NOT NULL, finished timestamptz
);
CREATE INDEX "ZoeAiAttempt_lane_state_created_idx" ON "ZoeAiAttempt"(lane,state,created);
CREATE INDEX "ZoeAiAttempt_provider_state_idx" ON "ZoeAiAttempt"(provider,state);
CREATE INDEX "ZoeAiAttempt_finished_idx" ON "ZoeAiAttempt"(finished);
CREATE TABLE "ZoeAiFrame" (
  attempt text NOT NULL REFERENCES "ZoeAiAttempt"(id) ON DELETE CASCADE,
  cursor integer NOT NULL, payload text NOT NULL,
  PRIMARY KEY(attempt,cursor)
);
CREATE TABLE "ZoeAiNonce" (nonce uuid PRIMARY KEY, expires timestamptz NOT NULL);
CREATE INDEX "ZoeAiNonce_expires_idx" ON "ZoeAiNonce"(expires);

-- Read-only projections for a dedicated role. No project files, account credentials or wallet writes.
CREATE VIEW "ZoeAiAuthorizedProject" AS
  SELECT b.id,c."ownerId",c."currentVersion" FROM "BuildProject" b
    JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE c."archivedAt" IS NULL AND b.status <> 'archived';
CREATE VIEW "ZoeAiBoundRequest" AS
  SELECT p."clientRequestId",p."requestSha256",p.provider,p.model,r."pricingVersionId",r."userId",r."idempotencyKey"
  FROM "AiCreditProviderRequest" p JOIN "AiCreditReservation" r ON r.id=p."reservationId"
  WHERE r.status='reserved' AND p."providerResponseId" IS NULL
    AND p."createdAt">(CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - interval '5 minutes';

CREATE VIEW "ZoeAiActiveGrant" AS
  SELECT a."userId",a.epoch,
    CASE WHEN support."ticketHash" IS NULL OR
      (support."revokedAt" IS NULL AND support."expiresAt">(clock_timestamp() AT TIME ZONE 'UTC')
       AND support."targetId"=a."userId" AND support."targetEpoch"=a.epoch AND support."actorEpoch"=authority.epoch
       AND 'admin'::"UserRole"=ANY(actor.roles) AND NOT ('admin'::"UserRole"=ANY(target.roles)))
    THEN s."sessionHash" END AS "sessionHash"
  FROM "ZoeBuildGenerationAccountAuthority" a
  LEFT JOIN "ZoeBuildGenerationSessionAuthority" s
    ON s."userId"=a."userId" AND s.epoch=a.epoch AND s."revokedAt" IS NULL
  LEFT JOIN "ZoeBuildSupportSession" support ON support."sessionHash"=s."sessionHash"
  LEFT JOIN "ZoeBuildGenerationAccountAuthority" authority ON authority."userId"=support."actorId"
  LEFT JOIN "User" actor ON actor.id=support."actorId"
  LEFT JOIN "User" target ON target.id=support."targetId";

-- Only already funded media jobs. No subscriber data, project content or storage credentials.
CREATE VIEW "ZoeAiFundedMedia" AS
  SELECT j.id,j."ownerId",j."buildProjectId",j."modelId",j."providerId",j."requestSha256",
         j.state,j."providerJobId",j."pollLeaseId",j."pollLeaseUntil",j."videoImportStage",j."createdAt"
    FROM "BuildMediaGenerationJob" j
    JOIN "AiCreditReservation" r ON r.id=j."creditReservationId" AND r."userId"=j."ownerId"
    JOIN "ZoeAiAuthorizedProject" p ON p.id=j."buildProjectId" AND p."ownerId"=j."ownerId"
    WHERE r.status='reserved' AND j.funding='credit-metered' AND j.state IN ('pending','dispatching');

-- Verify a reference without disclosing bucket paths or object-store credentials.
CREATE VIEW "ZoeAiPrivateImage" AS
  SELECT a.id,a."ownerId",a."buildProjectId",a."mimeType",a."byteLength",a.sha256
  FROM "BuildMediaAsset" a
  JOIN "ZoeAiAuthorizedProject" p ON p.id=a."buildProjectId" AND p."ownerId"=a."ownerId"
  WHERE a.state='ready' AND a.visibility='private' AND a.kind='image' AND a."trashedAt" IS NULL;
