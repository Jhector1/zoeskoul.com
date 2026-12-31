-- Only loaded into a newly initialized local fixture cluster.
BEGIN;
INSERT INTO "User"(id,"updatedAt") SELECT id,now() FROM unnest(ARRAY['owner','admin','editor','restricted','revoked','other']) id;
INSERT INTO "ZoeBuildGenerationAccountAuthority" SELECT id,gen_random_uuid() FROM "User";
INSERT INTO "ZoeBuildGenerationSessionAuthority"("userId",epoch,"sessionHash")
 SELECT "userId",epoch,repeat(md5("userId"),2) FROM "ZoeBuildGenerationAccountAuthority";
INSERT INTO "CodeProject"(id,"ownerId",title,language,workspace,"currentVersion","updatedAt")
 VALUES ('code','owner','Historical site','web','{"version":2,"nodes":[]}',2,now()),('other-code','other','Other','web','{}',1,now());
INSERT INTO "BuildProject"(id,"codeProjectId","updatedAt") VALUES ('site','code',now()),('unrelated','other-code',now());
INSERT INTO "PlatformBusiness"(id,"ownerId") VALUES ('team','owner');
INSERT INTO "PlatformBusinessMember" SELECT 'team',id,CASE WHEN id IN ('owner','admin') THEN id ELSE 'member' END,
 CASE WHEN id='revoked' THEN now() END FROM "User" WHERE id<>'other';
INSERT INTO "PlatformBusinessResource" VALUES ('team','project','site'),('team','workspace','team');
INSERT INTO "PlatformBusinessPermission" VALUES
 ('team','admin','project','site','project.read'),('team','editor','project','site','project.edit'),
 ('team','revoked','project','site','project.edit'),('team','owner','workspace','team','mail.open'),
 ('team','owner','workspace','team','mail.studio');
INSERT INTO "MailTenant"(id,"ownerId","runtimeLogin",enabled) VALUES ('team','owner','mail_fixture',true);
INSERT INTO "MailProject" VALUES ('team','site');
INSERT INTO "MailDesign"("tenantId","projectId",id,series,revision,actor,subject,preheader,source,html,text,hash,bytes)
 VALUES ('team','site',gen_random_uuid(),gen_random_uuid(),1,'owner','Welcome','Hello','<mjml/>','<p>Hello</p>','Hello',repeat('b',64),7);
INSERT INTO "ZoeBuildChatLineage" VALUES ('site',2,now(),'{"source":"fixture"}',NULL);
INSERT INTO "ZoeBuildChatMessage"(id,"buildProjectId","savedVersion","clientTurnId",role,text)
 VALUES ('m1','site',2,'turn1','user','Prepare the homepage'),('m2','site',2,'turn2','assistant','Draft ready');
INSERT INTO "ZoeBuildAgentCheckpoint"("buildProjectId","userId","operationId","sourceVersion","requestSha256","nextStep",phase,"stagedFileCount","keyId",nonce,tag,ciphertext,"contentSha256","updatedAt")
 VALUES ('site','owner','interrupted',2,repeat('c',64),4,'working',1,'fixture','nonce','tag','opaque-fixture',repeat('e',64),now());
INSERT INTO "BuildMediaAsset"(id,"buildProjectId","ownerId","objectKey",sha256,kind,origin,visibility,state,"mimeType","byteLength","updatedAt")
 VALUES ('image','site','owner','synthetic-only/image',repeat('d',64),'image','generated','private','ready','image/png',128,now());
INSERT INTO "AiCreditWallet"("userId") VALUES ('owner');
INSERT INTO "AiCreditReservation"(id,"userId","idempotencyKey",status,"maximumUnits","settledUnits","pricingVersionId","conversionVersionId","creditUnitsPerCredit","creditValueUsdNano","markupNumerator","markupDenominator")
 VALUES ('r1','owner','historical','settled',100,40,'fixture','fixture',1,1,1,1),('r2','owner','interrupted','reserved',100,0,'fixture','fixture',1,1,1,1);
INSERT INTO "AiCreditProviderRequest"(id,"reservationId",provider,model,"clientRequestId","requestSha256","providerResponseId","receiptUsageSha256","receiptCostUsdNano","receiptRecordedAt")
 VALUES ('pr1','r1','openai','fixture','request1',repeat('a',64),'processed',repeat('b',64),'40',now()),
 ('pr2','r2','deepseek','fixture','request2',repeat('a',64),NULL,NULL,NULL,NULL);
INSERT INTO "AiCreditLot"(id,"userId","sourceKey",kind,"grantedUnits","availableUnits","reservedUnits","consumedUnits")
 VALUES ('lot','owner','synthetic-grant','purchased',500,360,100,40);
INSERT INTO "AiCreditReservationAllocation" VALUES ('r1','lot',100,40,60),('r2','lot',100,0,0);
INSERT INTO "AiCreditLedgerEntry"(id,"userId","lotId","reservationId","eventKey",kind,"availableDelta","reservedDelta","consumedDelta") VALUES
 ('l1','owner','lot',NULL,'grant','grant',500,0,0),
 ('l2','owner','lot','r1','hold1','reserve',-100,100,0),
 ('l3','owner','lot','r1','charge','consume',0,-40,40),
 ('l4','owner','lot','r1','release','release',60,-60,0),
 ('l5','owner','lot','r2','hold2','reserve',-100,100,0);
INSERT INTO "BuildMediaGenerationJob"(id,"ownerId","buildProjectId",kind,"providerId","modelId","requestSha256","assetId",state,funding,"utcDay","dailySlot","updatedAt")
 VALUES ('historic-job','owner','site','image','openai','fixture',repeat('d',64),'image','completed','credit-metered','2026-10-01',1,now());
COMMIT;
