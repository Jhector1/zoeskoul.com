BEGIN;
-- Preserve the original applied migration. The lineage column is timestamp(3)
-- without time zone and follows the existing UTC Prisma revision convention.
LOCK TABLE "CodeProject", "BuildProject", "CodeProjectRevision", "ZoeBuildChatLineage" IN SHARE ROW EXCLUSIVE MODE;
-- Refuse to certify pre-correction head-generated timestamps without evidence.
-- Existing snapshot-derived rows are already UTC and must not be shifted.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "ZoeBuildChatLineage" l
    JOIN "BuildProject" b ON b.id=l."buildProjectId"
    LEFT JOIN "CodeProjectRevision" r ON r."projectId"=b."codeProjectId" AND r.version=l.version
    WHERE r.version IS NULL OR r."createdAt" IS DISTINCT FROM l."createdAt"
  ) THEN
    RAISE EXCEPTION 'CHAT_LINEAGE_PREEXISTING_TIMESTAMPS_REQUIRE_EVIDENCE';
  END IF;
END;
$$;
-- Take the timestamp when the head is actually advanced, not when its
-- enclosing transaction began. Explicit UTC is independent of session TZ.
CREATE OR REPLACE FUNCTION zoebuild_chat_lineage_head() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW."currentVersion" <= OLD."currentVersion" THEN RETURN NEW; END IF;
  INSERT INTO public."ZoeBuildChatLineage" ("buildProjectId","version","createdAt","meta","note")
  SELECT b.id,NEW."currentVersion",(clock_timestamp() AT TIME ZONE 'UTC'),
    jsonb_build_object('baseVersion',public.zoebuild_chat_selected_version(OLD."currentVersion",OLD.meta)),
    CASE WHEN public.zoebuild_chat_selected_version(NEW."currentVersion",NEW.meta) <> NEW."currentVersion"
      THEN 'ZoeBuild internal lineage' ELSE NULL END
  FROM public."BuildProject" b WHERE b."codeProjectId"=NEW.id
  ON CONFLICT ("buildProjectId","version") DO NOTHING;
  RETURN NEW;
END;
$$;
COMMIT;
