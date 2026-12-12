-- Persist the requested resolution before dispatch; every preexisting video was 720p.
BEGIN;
ALTER TABLE "BuildMediaGenerationJob" ADD COLUMN "videoResolution" VARCHAR(4);
UPDATE "BuildMediaGenerationJob" SET "videoResolution" = '720p' WHERE "kind" = 'video';
ALTER TABLE "BuildMediaGenerationJob" ADD CONSTRAINT "BuildMediaGenerationJob_video_resolution_check" CHECK (
  ("kind" = 'image' AND "videoResolution" IS NULL) OR
  ("kind" = 'video' AND "videoResolution" IS NOT NULL AND "videoResolution" IN ('360p','720p'))
);
CREATE FUNCTION "zoebuild_protect_media_video_resolution"() RETURNS trigger LANGUAGE plpgsql AS $body$
BEGIN
  IF NEW."videoResolution" IS DISTINCT FROM OLD."videoResolution" THEN
    RAISE EXCEPTION 'MEDIA_VIDEO_RESOLUTION_IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$body$;
CREATE TRIGGER "BuildMediaGenerationJob_video_resolution_guard" BEFORE UPDATE ON "BuildMediaGenerationJob"
  FOR EACH ROW EXECUTE FUNCTION "zoebuild_protect_media_video_resolution"();
COMMIT;
