CREATE TABLE "ZoeBuildCandidateCommerceGrant" (
 "id" VARCHAR(64) PRIMARY KEY CHECK ("id" ~ '^[a-f0-9]{64}$'),
 "nonce" VARCHAR(36) NOT NULL,
 "projectId" TEXT NOT NULL REFERENCES "BuildProject"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "ownerId" TEXT NOT NULL,
 "binding" VARCHAR(64) NOT NULL CHECK ("binding" ~ '^[a-f0-9]{64}$'),
 "productRequired" BOOLEAN NOT NULL,
 "expiresAt" TIMESTAMPTZ(3) NOT NULL,
 "requests" INTEGER NOT NULL DEFAULT 0 CHECK ("requests" BETWEEN 0 AND 160),
 "reads" INTEGER NOT NULL DEFAULT 0 CHECK ("reads" BETWEEN 0 AND 40),
 "successfulReads" INTEGER NOT NULL DEFAULT 0 CHECK ("successfulReads" BETWEEN 0 AND "reads"),
 "observedMethods" JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof("observedMethods")='object'),
 "images" JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof("images")='array' AND jsonb_array_length("images")<=400),
 "busyToken" VARCHAR(36)
);
CREATE INDEX "ZoeBuildCandidateCommerceGrant_expiresAt_idx" ON "ZoeBuildCandidateCommerceGrant"("expiresAt");
