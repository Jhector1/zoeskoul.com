CREATE TYPE "PlatformResourceKey" AS ENUM ('build_project_bytes', 'build_media_bytes', 'build_workspace_bytes', 'learn_workspace_bytes');
CREATE TYPE "PlatformResourceReservationState" AS ENUM ('reserved', 'settled', 'released');

CREATE TABLE "PlatformResourceAccount" (
  "userId" TEXT NOT NULL,
  "resource" "PlatformResourceKey" NOT NULL,
  "includedUnits" BIGINT NOT NULL DEFAULT 0 CHECK ("includedUnits" >= 0),
  "usedUnits" BIGINT NOT NULL DEFAULT 0 CHECK ("usedUnits" >= 0),
  "meteredAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PlatformResourceAccount_pkey" PRIMARY KEY ("userId", "resource"),
  CONSTRAINT "PlatformResourceAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE TABLE "PlatformResourceGrant" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "resource" "PlatformResourceKey" NOT NULL,
  "sourceKey" VARCHAR(160) NOT NULL,
  "units" BIGINT NOT NULL CHECK ("units" > 0),
  "startsAt" TIMESTAMP(3) NOT NULL,
  "endsAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PlatformResourceGrant_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PlatformResourceGrant_period_check" CHECK ("endsAt" IS NULL OR "endsAt" > "startsAt"),
  CONSTRAINT "PlatformResourceGrant_userId_resource_fkey" FOREIGN KEY ("userId", "resource") REFERENCES "PlatformResourceAccount"("userId", "resource") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "PlatformResourceGrant_sourceKey_key" ON "PlatformResourceGrant"("sourceKey");
CREATE INDEX "PlatformResourceGrant_active_idx" ON "PlatformResourceGrant"("userId", "resource", "revokedAt", "startsAt", "endsAt");
CREATE TABLE "PlatformResourceReservation" (
  "userId" TEXT NOT NULL,
  "resource" "PlatformResourceKey" NOT NULL,
  "operationKey" VARCHAR(160) NOT NULL,
  "maximumUnits" BIGINT NOT NULL CHECK ("maximumUnits" > 0),
  "settledUnits" BIGINT NOT NULL DEFAULT 0,
  "state" "PlatformResourceReservationState" NOT NULL DEFAULT 'reserved',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMP(3),
  CONSTRAINT "PlatformResourceReservation_pkey" PRIMARY KEY ("userId", "resource", "operationKey"),
  CONSTRAINT "PlatformResourceReservation_units_check" CHECK ("settledUnits" >= 0 AND "settledUnits" <= "maximumUnits"),
  CONSTRAINT "PlatformResourceReservation_state_check" CHECK (("state" = 'reserved' AND "finishedAt" IS NULL AND "settledUnits" = 0) OR ("state" = 'released' AND "finishedAt" IS NOT NULL AND "settledUnits" = 0) OR ("state" = 'settled' AND "finishedAt" IS NOT NULL)),
  CONSTRAINT "PlatformResourceReservation_userId_resource_fkey" FOREIGN KEY ("userId", "resource") REFERENCES "PlatformResourceAccount"("userId", "resource") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "PlatformResourceReservation_userId_resource_state_idx" ON "PlatformResourceReservation"("userId", "resource", "state");
