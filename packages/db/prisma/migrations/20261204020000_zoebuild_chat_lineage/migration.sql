BEGIN;
-- Metadata only; no source bytes, chat text, media references or credentials.
-- Serialize backfill and trigger installation with existing source writers.
LOCK TABLE "CodeProject", "BuildProject", "CodeProjectRevision" IN SHARE ROW EXCLUSIVE MODE;
CREATE TABLE "ZoeBuildChatLineage" (
  "buildProjectId" TEXT NOT NULL,
  "version" INTEGER NOT NULL CHECK ("version" >= 1),
  "createdAt" TIMESTAMP(3) NOT NULL,
  "meta" JSONB NOT NULL,
  "note" TEXT,
  CONSTRAINT "ZoeBuildChatLineage_pkey" PRIMARY KEY ("buildProjectId", "version"),
  CONSTRAINT "ZoeBuildChatLineage_buildProjectId_fkey" FOREIGN KEY ("buildProjectId") REFERENCES "BuildProject"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
-- Preserve the historical reader's distinction between missing and invalid markers.
CREATE FUNCTION zoebuild_chat_lineage_meta(value JSONB) RETURNS JSONB
LANGUAGE SQL IMMUTABLE SET search_path = pg_catalog, public AS $$
  SELECT COALESCE(jsonb_object_agg(key, CASE
    WHEN key = 'lastMutation' THEN CASE WHEN val = '"history-restore"'::jsonb THEN val ELSE 'null'::jsonb END
    WHEN jsonb_typeof(val) = 'number' THEN val ELSE 'null'::jsonb END), '{}'::jsonb)
  FROM jsonb_each(CASE WHEN jsonb_typeof(value) = 'object' THEN value ELSE '{}'::jsonb END) AS fields(key,val)
  WHERE key IN ('baseVersion','activeHistoryVersion','activeHistorySourceVersion','restoredSnapshotVersion','restoredFromVersion','lastMutation');
$$;
-- Match activeSavedHistoryVersion: current exact marker first, then exact restore marker.
CREATE FUNCTION zoebuild_chat_selected_version(source_version INTEGER, value JSONB) RETURNS INTEGER
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public AS $$
DECLARE selected NUMERIC;
BEGIN
  IF value->'activeHistorySourceVersion' = to_jsonb(source_version)
     AND jsonb_typeof(value->'activeHistoryVersion') = 'number' THEN
    selected := (value->>'activeHistoryVersion')::numeric;
    IF selected >= 1 AND selected <= source_version AND trunc(selected) = selected THEN RETURN selected::integer; END IF;
  END IF;
  IF value->'lastMutation' = '"history-restore"'::jsonb
     AND value->'restoredSnapshotVersion' = to_jsonb(source_version)
     AND jsonb_typeof(value->'restoredFromVersion') = 'number' THEN
    selected := (value->>'restoredFromVersion')::numeric;
    IF selected >= 1 AND selected <= source_version AND trunc(selected) = selected THEN RETURN selected::integer; END IF;
  END IF;
  RETURN source_version;
END;
$$;
-- Backfill only actual retained revision metadata. Never invent past source versions.
INSERT INTO "ZoeBuildChatLineage" ("buildProjectId","version","createdAt","meta","note")
SELECT b.id,r.version,r."createdAt",zoebuild_chat_lineage_meta(r.meta),
  CASE WHEN starts_with(r.note,'ZoeBuild internal ') THEN 'ZoeBuild internal lineage' ELSE NULL END
FROM "BuildProject" b JOIN "CodeProjectRevision" r ON r."projectId"=b."codeProjectId";
-- Source head advancement can occur without a snapshot. Capture the previous
-- *actual selected* version in the same transaction as the canonical head write.
CREATE FUNCTION zoebuild_chat_lineage_head() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW."currentVersion" <= OLD."currentVersion" THEN RETURN NEW; END IF;
  INSERT INTO public."ZoeBuildChatLineage" ("buildProjectId","version","createdAt","meta","note")
  SELECT b.id,NEW."currentVersion",CURRENT_TIMESTAMP,
    jsonb_build_object('baseVersion',public.zoebuild_chat_selected_version(OLD."currentVersion",OLD.meta)),
    CASE WHEN public.zoebuild_chat_selected_version(NEW."currentVersion",NEW.meta) <> NEW."currentVersion"
      THEN 'ZoeBuild internal lineage' ELSE NULL END
  FROM public."BuildProject" b WHERE b."codeProjectId"=NEW.id
  ON CONFLICT ("buildProjectId","version") DO NOTHING;
  RETURN NEW;
END;
$$;
CREATE TRIGGER zoebuild_chat_lineage_head AFTER UPDATE OF "currentVersion" ON "CodeProject"
FOR EACH ROW WHEN (OLD."currentVersion" IS DISTINCT FROM NEW."currentVersion") EXECUTE FUNCTION zoebuild_chat_lineage_head();
-- If the source snapshot is created independently (including initial creation),
-- retain its proven metadata unless a canonical head transition already recorded it.
CREATE FUNCTION zoebuild_chat_lineage_revision() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  INSERT INTO public."ZoeBuildChatLineage" ("buildProjectId","version","createdAt","meta","note")
  SELECT b.id,NEW.version,NEW."createdAt",public.zoebuild_chat_lineage_meta(NEW.meta),
    CASE WHEN starts_with(NEW.note,'ZoeBuild internal ') THEN 'ZoeBuild internal lineage' ELSE NULL END
  FROM public."BuildProject" b WHERE b."codeProjectId"=NEW."projectId"
  ON CONFLICT ("buildProjectId","version") DO NOTHING;
  RETURN NEW;
END;
$$;
CREATE TRIGGER zoebuild_chat_lineage_revision AFTER INSERT ON "CodeProjectRevision"
FOR EACH ROW EXECUTE FUNCTION zoebuild_chat_lineage_revision();
-- Initial project creation can create its source snapshot before BuildProject.
CREATE FUNCTION zoebuild_chat_lineage_project() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  INSERT INTO public."ZoeBuildChatLineage" ("buildProjectId","version","createdAt","meta","note")
  SELECT NEW.id,r.version,r."createdAt",public.zoebuild_chat_lineage_meta(r.meta),
    CASE WHEN starts_with(r.note,'ZoeBuild internal ') THEN 'ZoeBuild internal lineage' ELSE NULL END
  FROM public."CodeProjectRevision" r WHERE r."projectId"=NEW."codeProjectId"
  ON CONFLICT ("buildProjectId","version") DO NOTHING;
  RETURN NEW;
END;
$$;
CREATE TRIGGER zoebuild_chat_lineage_project AFTER INSERT ON "BuildProject"
FOR EACH ROW EXECUTE FUNCTION zoebuild_chat_lineage_project();
COMMIT;
