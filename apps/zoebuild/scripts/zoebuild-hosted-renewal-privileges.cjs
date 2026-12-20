'use strict';
// Read contract for the canonical grant projections and their existing paid
// and Free entitlement reads. No full-table grants, source blobs, vault data,
// provider credentials or user password columns. This is not a provisioner.
const {HOSTED_RENEWAL_ROLE}=require('./zoebuild-worker-platform-identity.cjs');
const columns=Object.freeze(Object.fromEntries(Object.entries({
 BuildProject:'id codeProjectId status stackId primaryCustomHostname redirectCustomDomains',
 CodeProject:'id ownerId archivedAt currentVersion',
 CodeProjectRevision:'projectId version',
 BuildHostedHostname:'buildProjectId hostname',
 BuildHostedPublicationOperation:'id buildProjectId action requestedByOwnerId targetDeploymentId targetSourceVersion targetArtifactHash targetObjectSha256 expectedGeneration completedAt supersededBy activationToken',
 BuildDeployment:'id buildProjectId sourceVersion artifactHash providerRef environment kind provider status hostname',
 BuildHostedActivation:'buildProjectId generation deploymentId activationToken',
 BuildRun:'id buildProjectId provider operation status completedAt errorCode sourceVersion meta startedAt',
 BuildResource:'id buildProjectId provider type status config providerRef secretRef',
 BuildCustomDomain:'hostname buildProjectId ownerId removedAt providerStatus sslStatus operationStatus operationKind',
 _prisma_migrations:'migration_name finished_at rolled_back_at',
 User:'id email stripeCustomerId billingCheckoutAttemptId billingCheckoutReservedAt',
 Subscription:'userId billingProduct status currentPeriodEnd stripeCustomerId stripeSubscriptionId priceId cancelAtPeriodEnd id trialEnd updatedAt',
 PlatformProductCheckoutReservation:'userId product attemptId reservedAt',
 PlatformSubscriptionHistoryReview:'subscriptionId ownerId historicalCustomerId reviewedCurrentCustomerId reviewedPriceId subscriptionUpdatedAt',
 StripeEvent:'subscriptionId objectId customerId livemode',
 AiCreditWallet:'userId riskFrozenAt',
 AiCreditLot:'id userId sourceKey kind grantedUnits availableUnits reservedUnits expiresAt',
 PlatformBuilderPeriodPayment:'subscriptionId customerId periodEnd periodStart priceId lotId amountMinor invoiceId paymentIntentId',
 PlatformBuilderUpgradePayment:'originalInvoiceId targetPriceId prorationDate lotId paymentIntentId',
 PlatformBuilderPaymentRiskBarrier:'paymentIntentId',
 PlatformBuilderCatalogPriceBinding:'priceId packageKey revisionId',
 PlatformBuilderCatalogRevision:'id plans',
 PlatformResourceGrant:'id sourceKey userId resource startsAt endsAt revokedAt units',
 PlatformResourceAccount:'userId resource meteredAt includedUnits',
 PlatformCapabilityPolicyHead:'product revisionId',
 PlatformCapabilityPolicyRevision:'id product configuration',
}).map(([table,names])=>[table,Object.freeze(names.split(' '))])));
// During the pre-migration handoff, domains are explicitly disabled. No
// missing-column probes, broad table reads or silent privilege fallback.
function hostedRenewalColumns(customDomainsEnabled,seoEnabled=false,domainRedirectsEnabled=false){
 if(typeof customDomainsEnabled!=="boolean"||typeof seoEnabled!=="boolean"||typeof domainRedirectsEnabled!=="boolean"||domainRedirectsEnabled&&!customDomainsEnabled)throw Error('HOSTED_RENEWAL_DOMAIN_MODE_INVALID');
 if(customDomainsEnabled&&!seoEnabled&&!domainRedirectsEnabled)return columns;
 const project=customDomainsEnabled?[...columns.BuildProject]:columns.BuildProject.filter(c=>c!=="primaryCustomHostname"&&c!=="redirectCustomDomains");
 if(seoEnabled)project.push("seoSettings");
 if(domainRedirectsEnabled)project.push("domainRedirects");
 const result={...columns,BuildProject:Object.freeze(project)};
 if(!customDomainsEnabled)delete result.BuildCustomDomain;
 return Object.freeze(result);
}
// PostgreSQL 17 effective ACLs, including inherited PUBLIC rights. A read-only
// transaction by itself is not a privilege boundary. Check every ordinary
// application relation, schema and custom security-definer function, not just
// the handful of tables that a current project happens to exercise.
const SQL=`WITH required AS (
 SELECT t.key AS rel,a.value AS col FROM jsonb_each($1::jsonb) t
 CROSS JOIN LATERAL jsonb_array_elements_text(t.value) a
), application_relations AS (
 SELECT c.oid,c.relname,c.relkind,n.nspname,c.relowner FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_' AND c.relkind IN ('r','p','v','m','f','S')
), actual_columns AS (
 SELECT r.*,a.attnum,a.attname FROM application_relations r JOIN pg_attribute a ON a.attrelid=r.oid
 WHERE r.relkind<>'S' AND a.attnum>0 AND NOT a.attisdropped
)
SELECT current_user::text AS role,session_user::text AS session_role,
 current_setting('default_transaction_read_only')='on' AS default_read_only,
 current_setting('transaction_read_only')='on' AS transaction_read_only,
 (SELECT rolcanlogin AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls OR rolinherit)
 FROM pg_roles WHERE rolname=current_user) AS restricted_role,
 NOT EXISTS(SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname=current_user) AS no_memberships,
 NOT has_database_privilege(current_user,current_database(),'CREATE') AND NOT EXISTS(SELECT 1 FROM pg_database d JOIN pg_roles r ON r.oid=d.datdba WHERE d.datname=current_database() AND r.rolname=current_user) AS no_database_ownership,
 has_schema_privilege(current_user,'public','USAGE') AND NOT EXISTS(SELECT 1 FROM pg_namespace n WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_' AND has_schema_privilege(current_user,n.oid,'CREATE')) AS restricted_schemas,
 NOT EXISTS(SELECT 1 FROM required q WHERE NOT EXISTS(SELECT 1 FROM actual_columns a WHERE a.nspname='public' AND a.relname=q.rel AND a.attname=q.col AND has_column_privilege(current_user,a.oid,a.attnum,'SELECT'))) AS required_reads,
 NOT EXISTS(SELECT 1 FROM actual_columns a WHERE has_column_privilege(current_user,a.oid,a.attnum,'SELECT') AND NOT EXISTS(SELECT 1 FROM required q WHERE a.nspname='public' AND a.relname=q.rel AND a.attname=q.col)) AS no_extra_reads,
 NOT EXISTS(SELECT 1 FROM application_relations a JOIN pg_roles r ON r.oid=a.relowner WHERE r.rolname=current_user) AND NOT EXISTS(SELECT 1 FROM pg_namespace n JOIN pg_roles r ON r.oid=n.nspowner WHERE r.rolname=current_user AND n.nspname !~ '^pg_') AND NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner WHERE r.rolname=current_user) AS no_object_ownership,
 NOT EXISTS(SELECT 1 FROM application_relations a WHERE CASE WHEN a.relkind='S' THEN has_sequence_privilege(current_user,a.oid,'SELECT,USAGE,UPDATE') ELSE has_table_privilege(current_user,a.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN') OR has_any_column_privilege(current_user,a.oid,'INSERT,UPDATE,REFERENCES') END) AS no_relation_writes,
 NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_' AND p.prosecdef AND has_function_privilege(current_user,p.oid,'EXECUTE')) AS no_custom_definer_execution,
 has_function_privilege(current_user,'pg_catalog.pg_control_system()','EXECUTE') AS cluster_identity_read`;
const flags=['default_read_only','transaction_read_only','restricted_role','no_memberships','no_database_ownership','restricted_schemas','required_reads','no_extra_reads','no_object_ownership','no_relation_writes','no_custom_definer_execution','cluster_identity_read'];
function verifyHostedRenewalObservation(rows){
 const r=Array.isArray(rows)&&rows.length===1?rows[0]:null;
 if(!r||r.role!==HOSTED_RENEWAL_ROLE||r.session_role!==HOSTED_RENEWAL_ROLE||flags.some(k=>r[k]!==true)){
  // Report only reviewed boolean labels, never relation data or credentials.
  const denied=flags.filter(k=>r?.[k]!==true);
  throw Object.assign(Error('HOSTED_RENEWAL_PRIVILEGES_DENIED'),{code:'HOSTED_RENEWAL_PRIVILEGES_DENIED',denied});
 }
 return true;
}
async function verifyHostedRenewalPrivileges(db,{customDomainsEnabled=true,seoEnabled=false,domainRedirectsEnabled=false}={}){
 const rows=await db.$transaction(async tx=>{
  await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
  return tx.$queryRawUnsafe(SQL,JSON.stringify(hostedRenewalColumns(customDomainsEnabled,seoEnabled,domainRedirectsEnabled)));
 },{timeout:15000});
 return verifyHostedRenewalObservation(rows);
}
module.exports={columns,hostedRenewalColumns,SQL,flags,verifyHostedRenewalObservation,verifyHostedRenewalPrivileges};
