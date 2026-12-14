-- Additive metadata only. Existing image/video objects and rows remain unchanged.
ALTER TABLE "BuildMediaAsset" ADD COLUMN "originalFileName" VARCHAR(240);
