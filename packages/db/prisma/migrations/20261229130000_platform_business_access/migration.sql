-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "PlatformResourceKey" ADD VALUE 'mail_v1_contacts';
ALTER TYPE "PlatformResourceKey" ADD VALUE 'mail_v1_subscribers';
ALTER TYPE "PlatformResourceKey" ADD VALUE 'mail_v1_audiences';
ALTER TYPE "PlatformResourceKey" ADD VALUE 'mail_v1_mailboxes';
ALTER TYPE "PlatformResourceKey" ADD VALUE 'mail_v1_sync_messages';
ALTER TYPE "PlatformResourceKey" ADD VALUE 'mail_v1_history_messages';
ALTER TYPE "PlatformResourceKey" ADD VALUE 'mail_v1_attachment_bytes';
ALTER TYPE "PlatformResourceKey" ADD VALUE 'mail_v1_storage_bytes';
ALTER TYPE "PlatformResourceKey" ADD VALUE 'mail_v1_business_sends';
ALTER TYPE "PlatformResourceKey" ADD VALUE 'mail_v1_transactional_sends';
ALTER TYPE "PlatformResourceKey" ADD VALUE 'mail_v1_marketing_sends';
ALTER TYPE "PlatformResourceKey" ADD VALUE 'mail_v1_campaign_concurrency';
ALTER TYPE "PlatformResourceKey" ADD VALUE 'mail_v1_automations';
ALTER TYPE "PlatformResourceKey" ADD VALUE 'mail_v1_provider_connections';

-- AlterTable
ALTER TABLE "PlatformResourceGrant" ADD COLUMN     "businessId" TEXT;

-- CreateTable
CREATE TABLE "PlatformBusiness" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlatformBusiness_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlatformBusinessMember" (
    "businessId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "PlatformBusinessMember_pkey" PRIMARY KEY ("businessId","userId")
);

-- CreateTable
CREATE TABLE "PlatformBusinessResource" (
    "businessId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,

    CONSTRAINT "PlatformBusinessResource_pkey" PRIMARY KEY ("businessId","kind","resourceId")
);

-- CreateTable
CREATE TABLE "PlatformBusinessPermission" (
    "businessId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "permission" TEXT NOT NULL,

    CONSTRAINT "PlatformBusinessPermission_pkey" PRIMARY KEY ("businessId","userId","kind","resourceId","permission")
);

-- CreateTable
CREATE TABLE "PlatformBusinessAudit" (
    "id" UUID NOT NULL,
    "businessId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "detail" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlatformBusinessAudit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PlatformBusiness_ownerId_idx" ON "PlatformBusiness"("ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "PlatformBusinessResource_kind_resourceId_key" ON "PlatformBusinessResource"("kind", "resourceId");

-- CreateIndex
CREATE INDEX "PlatformBusinessAudit_businessId_createdAt_idx" ON "PlatformBusinessAudit"("businessId", "createdAt");

-- AddForeignKey
ALTER TABLE "PlatformResourceGrant" ADD CONSTRAINT "PlatformResourceGrant_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "PlatformBusiness"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlatformBusinessMember" ADD CONSTRAINT "PlatformBusinessMember_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "PlatformBusiness"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlatformBusinessResource" ADD CONSTRAINT "PlatformBusinessResource_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "PlatformBusiness"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlatformBusinessPermission" ADD CONSTRAINT "PlatformBusinessPermission_businessId_userId_fkey" FOREIGN KEY ("businessId", "userId") REFERENCES "PlatformBusinessMember"("businessId", "userId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlatformBusinessPermission" ADD CONSTRAINT "PlatformBusinessPermission_businessId_kind_resourceId_fkey" FOREIGN KEY ("businessId", "kind", "resourceId") REFERENCES "PlatformBusinessResource"("businessId", "kind", "resourceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlatformBusinessAudit" ADD CONSTRAINT "PlatformBusinessAudit_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "PlatformBusiness"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "PlatformBusinessMember" ADD CONSTRAINT business_role CHECK (role IN ('owner','admin','member'));
-- A private, login-bound projection. No table grants on Users, grants or business membership.
CREATE FUNCTION public.mail_context(business text, actor text)
RETURNS TABLE(epoch uuid, rights jsonb, limits jsonb) LANGUAGE sql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
 SELECT a.epoch,
  COALESCE((SELECT jsonb_agg(jsonb_build_array(p.kind,p."resourceId",p.permission))
   FROM public."PlatformBusinessPermission" p WHERE p."businessId"=b.id AND p."userId"=actor),'[]'::jsonb),
  COALESCE((SELECT jsonb_object_agg(q.resource,q.total::text) FROM (
   SELECT g.resource, sum(g.units) AS total FROM public."PlatformResourceGrant" g
    JOIN public."PlatformResourceAccount" r USING ("userId",resource)
    WHERE g."businessId"=b.id AND g."userId"=b."ownerId" AND r."meteredAt" IS NOT NULL
      AND left(g.resource::text,8)='mail_v1_' AND g."revokedAt" IS NULL AND g."startsAt"<=(statement_timestamp() AT TIME ZONE 'UTC')
      AND g."endsAt">(statement_timestamp() AT TIME ZONE 'UTC') GROUP BY g.resource
  ) q),'{}'::jsonb)
 FROM public."MailTenant" t JOIN public."PlatformBusiness" b ON b.id=t.id AND b."ownerId"=t."ownerId"
 JOIN public."PlatformBusinessMember" m ON m."businessId"=b.id AND m."userId"=actor AND m."revokedAt" IS NULL
 JOIN public."ZoeBuildGenerationAccountAuthority" a ON a."userId"=actor
 WHERE t.id=business AND t."runtimeLogin"=session_user AND t.enabled
 FOR SHARE OF t,b,m,a
$$;
REVOKE ALL ON FUNCTION public.mail_context(text,text) FROM PUBLIC;

-- Tenant runtime can only rotate the exact active member epoch after authenticated logout.
CREATE FUNCTION public.mail_revoke(business text, actor text, expected uuid)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 UPDATE public."ZoeBuildGenerationAccountAuthority" SET epoch=gen_random_uuid()
 WHERE "userId"=actor AND epoch=expected AND EXISTS (
   SELECT FROM public."MailTenant" t JOIN public."PlatformBusinessMember" m ON m."businessId"=t.id
   WHERE t.enabled AND t.id=business AND t."runtimeLogin"=session_user AND m."userId"=actor AND m."revokedAt" IS NULL)
 RETURNING true
$$;
REVOKE ALL ON FUNCTION public.mail_revoke(text,text,uuid) FROM PUBLIC;
