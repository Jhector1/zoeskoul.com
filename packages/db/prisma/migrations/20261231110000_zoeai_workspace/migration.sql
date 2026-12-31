-- Derived authority only. Owning a role never grants another member's project.
-- Transfer invalidates the old binding even when membership rows still exist.
CREATE VIEW "ZoeAiWorkspaceAccess" WITH (security_barrier=true) AS
SELECT b.id AS workspace, p.id AS project, m."userId" AS actor, p."currentVersion" AS revision,
       g.permission
FROM "PlatformBusiness" b
JOIN "PlatformBusinessResource" r ON r."businessId"=b.id AND r.kind='project'
JOIN "ZoeAiAuthorizedProject" p ON p.id=r."resourceId" AND p."ownerId"=b."ownerId"
JOIN "PlatformBusinessMember" m ON m."businessId"=b.id AND m."revokedAt" IS NULL
JOIN "PlatformBusinessPermission" g ON g."businessId"=b.id AND g."userId"=m."userId"
WHERE ((m.role='owner' AND m."userId"=b."ownerId") OR m.role IN ('admin','member'))
 AND ((g.kind='project' AND g."resourceId"=p.id AND g.permission IN ('project.read','project.edit'))
 OR (g.kind='workspace' AND g."resourceId"=b.id AND g.permission='mail.studio'
     AND m."userId"=b."ownerId"
     AND EXISTS (SELECT FROM "MailProject" mp JOIN "MailTenant" t ON t.id=mp."tenantId"
                 WHERE t.id=b.id AND t.enabled AND t."ownerId"=b."ownerId" AND mp."projectId"=p.id)
     AND EXISTS (SELECT FROM "PlatformBusinessPermission" op WHERE op."businessId"=b.id
                 AND op."userId"=m."userId" AND op.kind='workspace' AND op."resourceId"=b.id AND op.permission='mail.open')));
