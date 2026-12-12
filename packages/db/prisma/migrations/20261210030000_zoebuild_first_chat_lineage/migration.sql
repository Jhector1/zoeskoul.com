BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE public."CodeProject", public."BuildProject", public."CodeProjectRevision", public."ZoeBuildChatLineage" IN SHARE ROW EXCLUSIVE MODE;
-- The zero bucket is a private conversation root, not a saved revision.
-- Only server-written evidence on the exact first snapshot can certify it.
CREATE FUNCTION public.zoebuild_chat_lineage_note(revision_version INTEGER, revision_meta JSONB, revision_note TEXT) RETURNS TEXT
LANGUAGE SQL IMMUTABLE SET search_path = pg_catalog, public AS $$
  SELECT CASE
    WHEN revision_version = 1 AND revision_meta->'baseVersion' = '0'::jsonb
      AND revision_note = 'ZoeBuild first verified application' THEN revision_note
    WHEN starts_with(revision_note,'ZoeBuild internal ') THEN 'ZoeBuild internal lineage'
    ELSE NULL END;
$$;
-- The canonical head write happens before the snapshot insert. Preserve the
-- head-derived time and parent, but enrich its note from the exact snapshot.
CREATE OR REPLACE FUNCTION public.zoebuild_chat_lineage_revision() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  INSERT INTO public."ZoeBuildChatLineage" AS lineage ("buildProjectId","version","createdAt","meta","note")
  SELECT b.id,NEW.version,NEW."createdAt",public.zoebuild_chat_lineage_meta(NEW.meta),
    public.zoebuild_chat_lineage_note(NEW.version,NEW.meta,NEW.note)
  FROM public."BuildProject" b WHERE b."codeProjectId"=NEW."projectId"
  ON CONFLICT ("buildProjectId","version") DO UPDATE SET "note"=EXCLUDED."note"
  WHERE lineage.version=1 AND lineage.meta->'baseVersion'='0'::jsonb
    AND lineage.note IS NULL AND EXCLUDED.note='ZoeBuild first verified application';
  RETURN NEW;
END;
$$;
-- Cover snapshot-before-BuildProject creation as well, without changing
-- the established positive-version/internal-restore selection policy.
CREATE OR REPLACE FUNCTION public.zoebuild_chat_lineage_project() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  INSERT INTO public."ZoeBuildChatLineage" ("buildProjectId","version","createdAt","meta","note")
  SELECT NEW.id,r.version,r."createdAt",public.zoebuild_chat_lineage_meta(r.meta),
    public.zoebuild_chat_lineage_note(r.version,r.meta,r.note)
  FROM public."CodeProjectRevision" r WHERE r."projectId"=NEW."codeProjectId"
  ON CONFLICT ("buildProjectId","version") DO NOTHING;
  RETURN NEW;
END;
$$;
-- Recover retained, provable first snapshots only. Existing parent/time and
-- any conflicting non-null note are never overwritten. No chat/source writes.
INSERT INTO public."ZoeBuildChatLineage" AS lineage ("buildProjectId","version","createdAt","meta","note")
SELECT b.id,r.version,r."createdAt",public.zoebuild_chat_lineage_meta(r.meta),r.note
FROM public."BuildProject" b JOIN public."CodeProjectRevision" r ON r."projectId"=b."codeProjectId"
JOIN public."CodeProject" c ON c.id=b."codeProjectId"
WHERE c."currentVersion">=1 AND public.zoebuild_chat_lineage_note(r.version,r.meta,r.note)='ZoeBuild first verified application'
ON CONFLICT ("buildProjectId","version") DO UPDATE SET "note"=EXCLUDED."note"
WHERE lineage.version=1 AND lineage.meta->'baseVersion'='0'::jsonb
  AND lineage.note IS NULL;
COMMIT;
