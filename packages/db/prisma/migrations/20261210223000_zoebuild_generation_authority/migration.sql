-- Additive only. No existing jobs, checkpoints, sessions or user data are changed.
BEGIN;
CREATE TABLE "ZoeBuildGenerationAccountAuthority" (
    "userId" TEXT NOT NULL,
    "epoch" UUID NOT NULL,
    CONSTRAINT "ZoeBuildGenerationAccountAuthority_pkey" PRIMARY KEY ("userId"),
    CONSTRAINT "ZoeBuildGenerationAccountAuthority_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "ZoeBuildGenerationSessionAuthority" (
    "sessionHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "epoch" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    CONSTRAINT "ZoeBuildGenerationSessionAuthority_pkey" PRIMARY KEY ("sessionHash"),
    CONSTRAINT "ZoeBuildGenerationSessionAuthority_hash_check" CHECK ("sessionHash" ~ '^[a-f0-9]{64}$'),
    CONSTRAINT "ZoeBuildGenerationSessionAuthority_userId_fkey" FOREIGN KEY ("userId") REFERENCES "ZoeBuildGenerationAccountAuthority"("userId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "ZoeBuildGenerationSessionAuthority_userId_idx" ON "ZoeBuildGenerationSessionAuthority"("userId");
COMMIT;
