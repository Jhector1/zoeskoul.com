-- Local fixture only. Model the application's pre-existing projection and
-- spend permissions separately from the V20 group memberships.
DO $$ BEGIN
  IF current_setting('data_directory') <> '/private/tmp/zoe22c/lab/data' OR current_user <> 'labroot'
     OR current_database() <> 'zoeskoul' OR inet_server_port() <> 5432 THEN RAISE EXCEPTION 'fixture only'; END IF;
END $$;
GRANT SELECT ON "PlatformBuilderPeriodPayment","PlatformBuilderUpgradePayment","PlatformBuilderPaymentRiskBarrier",
 "PlatformBuilderCatalogPriceBinding","PlatformBuilderCatalogRevision","PlatformResourceGrant","PlatformCapabilityPolicyRevision",
 "PlatformCapabilityPolicyHead" TO zoeskoul_app;
GRANT SELECT,INSERT,UPDATE ON "AiCreditWallet","AiCreditLot","AiCreditReservation","AiCreditReservationAllocation","AiCreditLedgerEntry" TO zoeskoul_app;
GRANT INSERT,UPDATE ON "ZoeBuildSupportSession" TO zoeskoul_app;
GRANT INSERT ON "ZoeBuildSupportAudit" TO zoeskoul_app;
GRANT SELECT ON "BuildSecret" TO zoeskoul_app;
-- Read-only dependencies of the compiled Web profile and Builder project list.
GRANT SELECT ON "UserMarketingPreference","BuildProject","CodeProject","BuildDeployment","BuildHostedHostname",
 "BuildHostedActivation","BuildHostedPublicationOperation","BuildRun" TO zoeskoul_app;
GRANT SELECT ON "PlatformWelcomeDelivery" TO zoeskoul_app;
