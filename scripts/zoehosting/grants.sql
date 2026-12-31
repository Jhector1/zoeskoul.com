-- Run once as schema owner. Provision login secrets separately.
BEGIN;
CREATE ROLE zoehosting_api NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT CONNECTION LIMIT 10;
CREATE ROLE zoehosting_worker NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT CONNECTION LIMIT 10;
ALTER ROLE zoehosting_api SET statement_timeout = '10s';
ALTER ROLE zoehosting_worker SET statement_timeout = '30s';
GRANT USAGE ON SCHEMA public TO zoehosting_api,zoehosting_worker;
GRANT SELECT,INSERT,DELETE ON "ZoeHostingNonce" TO zoehosting_api;
GRANT SELECT ON "CodeProjectRevision","BuildManagedBinaryRevision","BuildManagedBinaryVariantPin",
 "CodeProject","BuildProject","BuildRun","BuildResource","BuildDeployment",
 "BuildArtifact","BuildArtifactFile","BuildHostedHostname","BuildHostedActivation",
 "BuildHostedPublicationOperation","BuildCustomDomain","PlatformCapabilityPolicyRevision",
 "PlatformCapabilityPolicyHead","Subscription","PlatformBuilderPeriodPayment",
 "PlatformBuilderUpgradePayment","PlatformBuilderPaymentRiskBarrier","AiCreditLot","AiCreditWallet",
 "PlatformBuilderCatalogPriceBinding","PlatformBuilderCatalogRevision","PlatformResourceGrant",
 "PlatformResourceAccount","PlatformResourceReservation" TO zoehosting_api,zoehosting_worker;
GRANT SELECT(id,roles,"stripeCustomerId") ON "User" TO zoehosting_api,zoehosting_worker;
GRANT INSERT ON "BuildRun" TO zoehosting_api,zoehosting_worker;
GRANT UPDATE ("sourceVersion",status,meta,"startedAt","completedAt","errorCode",summary,"updatedAt")
 ON "BuildRun" TO zoehosting_api,zoehosting_worker;
GRANT UPDATE ("primaryCustomHostname","redirectCustomDomains","domainRedirects","updatedAt")
 ON "BuildProject" TO zoehosting_api;
GRANT INSERT,UPDATE ON "BuildCustomDomain" TO zoehosting_api;
GRANT INSERT,UPDATE ON "BuildHostedHostname","BuildDeployment","BuildHostedActivation",
 "BuildHostedPublicationOperation","BuildArtifact","BuildArtifactFile" TO zoehosting_worker;
GRANT SELECT ON "_prisma_migrations" TO zoehosting_worker;
GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO zoehosting_api,zoehosting_worker;
-- Accounting is performed through platformResourceLedger. No grant creation,
-- policy changes, wallet writes or subscription mutations.
GRANT SELECT ON "BuildManagedBinaryUploadIntent","BuildManagedBinaryRevision","BuildMediaAsset",
 "BuildMediaGenerationJob","BuildMediaOptimizationAttempt","BuildMediaVariant" TO zoehosting_worker;
GRANT INSERT, UPDATE ("usedUnits","updatedAt") ON "PlatformResourceAccount" TO zoehosting_worker;
GRANT INSERT, UPDATE ("settledUnits","state","finishedAt") ON "PlatformResourceReservation" TO zoehosting_worker;
GRANT SELECT ("buildProjectId",state) ON "BuildProductionRecordInsertReceipt" TO zoehosting_api,zoehosting_worker;
GRANT UPDATE ("updatedAt") ON "BuildProject" TO zoehosting_worker;
GRANT SELECT ("buildProjectId","completedAt") ON "BuildMediaOriginalPurge" TO zoehosting_api,zoehosting_worker;
GRANT SELECT ON "BuildMediaAsset","BuildMediaVariant" TO zoehosting_api;
-- New roles are created after replay on a disposable database. No direct
-- admission-table privileges or transition grants are needed.
GRANT EXECUTE ON FUNCTION public.hosting_authority_ready(text),
 public.hosting_authority_admit(text,uuid),public.hosting_authority_leave(text,uuid)
 TO zoehosting_api,zoehosting_worker;
GRANT EXECUTE ON FUNCTION public.hosting_lock_production_binding(uuid,text,text,integer,text,text,text,text,text,text) TO zoehosting_worker;
GRANT EXECUTE ON FUNCTION public.hosting_delegate(uuid,text,text,text) TO zoehosting_worker;
COMMIT;
