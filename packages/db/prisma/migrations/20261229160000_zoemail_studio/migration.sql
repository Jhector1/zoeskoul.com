-- CreateTable
CREATE TABLE "MailDesign" (
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "id" UUID NOT NULL,
    "series" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "actor" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "preheader" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "html" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MailDesign_pkey" PRIMARY KEY ("tenantId","id")
);

-- CreateIndex
CREATE INDEX "MailDesign_tenantId_projectId_createdAt_idx" ON "MailDesign"("tenantId", "projectId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "MailDesign_tenantId_series_revision_key" ON "MailDesign"("tenantId", "series", "revision");

-- AddForeignKey
ALTER TABLE "MailDesign" ADD CONSTRAINT "MailDesign_tenantId_projectId_fkey" FOREIGN KEY ("tenantId", "projectId") REFERENCES "MailProject"("tenantId", "projectId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "MailDesign" ENABLE ROW LEVEL SECURITY;
CREATE POLICY mail_scope ON "MailDesign" USING ("tenantId" IN (SELECT id FROM public."MailTenant" WHERE enabled AND "runtimeLogin"=session_user));
CREATE FUNCTION public.mail_media(business text, project text, actor text) RETURNS TABLE(id text,name text,sha text) LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT m.id::text,COALESCE(m."displayName",m."originalFileName",m.id)::text,m.sha256::text FROM public."BuildMediaAsset" m
 WHERE public.mail_owner_epoch(business,project,actor) IS NOT NULL AND public.mail_bound_project(business,project)
 AND m."ownerId"=actor AND m."buildProjectId"=project AND m.kind='image' AND m."trashedAt" IS NULL
 ORDER BY m."createdAt" DESC LIMIT 60
$$;
REVOKE ALL ON FUNCTION public.mail_media(text,text,text) FROM PUBLIC;
