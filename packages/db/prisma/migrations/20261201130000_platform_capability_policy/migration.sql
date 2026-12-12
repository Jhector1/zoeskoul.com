CREATE TABLE "PlatformCapabilityPolicyRevision" (
  "id" VARCHAR(64) PRIMARY KEY,
  "product" VARCHAR(32) NOT NULL,
  "configuration" JSONB NOT NULL,
  "publishedBy" VARCHAR(160) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PlatformCapabilityPolicyRevision_product_id_key" UNIQUE ("product", "id")
);
CREATE TABLE "PlatformCapabilityPolicyHead" (
  "product" VARCHAR(32) PRIMARY KEY,
  "revisionId" VARCHAR(64) NOT NULL,
  CONSTRAINT "PlatformCapabilityPolicyHead_product_revisionId_fkey" FOREIGN KEY ("product", "revisionId") REFERENCES "PlatformCapabilityPolicyRevision"("product", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE FUNCTION platform_capability_revision_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Capability policy revisions are immutable';
END;
$$;
CREATE TRIGGER platform_capability_revision_immutable BEFORE UPDATE OR DELETE ON "PlatformCapabilityPolicyRevision" FOR EACH ROW EXECUTE FUNCTION platform_capability_revision_immutable();
INSERT INTO "PlatformCapabilityPolicyRevision" ("id", "product", "configuration", "publishedBy") VALUES
 ('builder-v1-initial', 'builder_ai', '
{
  "schemaVersion": 1,
  "global": {
    "chat": true,
    "website": true,
    "image": true,
    "video": true,
    "full_stack": true,
    "database": true,
    "publish": true,
    "custom_domain": true,
    "team": true,
    "advanced_deploy": true,
    "ai_edit": true,
    "live_preview": true
  },
  "plans": {
    "free": {
      "chat": true,
      "website": true,
      "image": true,
      "video": true,
      "full_stack": true,
      "database": false,
      "publish": false,
      "custom_domain": false,
      "team": false,
      "advanced_deploy": false,
      "ai_edit": true,
      "live_preview": true
    },
    "basic": {
      "chat": true,
      "website": true,
      "image": true,
      "video": true,
      "full_stack": true,
      "database": false,
      "publish": true,
      "custom_domain": true,
      "team": false,
      "advanced_deploy": false,
      "ai_edit": true,
      "live_preview": true
    },
    "intermediate": {
      "chat": true,
      "website": true,
      "image": true,
      "video": true,
      "full_stack": true,
      "database": true,
      "publish": true,
      "custom_domain": true,
      "team": false,
      "advanced_deploy": false,
      "ai_edit": true,
      "live_preview": true
    },
    "advanced": {
      "chat": true,
      "website": true,
      "image": true,
      "video": true,
      "full_stack": true,
      "database": true,
      "publish": true,
      "custom_domain": true,
      "team": true,
      "advanced_deploy": true,
      "ai_edit": true,
      "live_preview": true
    }
  }
}
'::jsonb, 'migration:20261201130000');
INSERT INTO "PlatformCapabilityPolicyHead" ("product", "revisionId") VALUES ('builder_ai', 'builder-v1-initial');
