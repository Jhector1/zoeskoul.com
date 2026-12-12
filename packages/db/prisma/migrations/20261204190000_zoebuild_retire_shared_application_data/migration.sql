-- Forward-only removal of the obsolete preproduction JSON record service.
-- Do not apply while a GEN8C4 process is running. No live data is discarded.
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE "BuildResource", "BuildNativeDataRecord" IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "BuildNativeDataRecord") THEN
    RAISE EXCEPTION 'GEN8D_RETIREMENT_BLOCKED_NONEMPTY_APPLICATION_DATA';
  END IF;
  IF EXISTS (SELECT 1 FROM "BuildResource" WHERE provider='zoebuild-native-data-v1'
    AND (type <> 'database' OR "providerRef" IS NOT NULL OR "secretRef" IS NOT NULL
      OR config::jsonb IS DISTINCT FROM '{"schemaVersion":1,"access":"owner-management-only"}'::jsonb)) THEN
    RAISE EXCEPTION 'GEN8D_RETIREMENT_BLOCKED_UNEXPECTED_RESOURCE';
  END IF;
END;
$$;
DROP TRIGGER "CodeProject_native_data_owner_guard" ON "CodeProject";
DROP TRIGGER "BuildProject_native_data_guard" ON "BuildProject";
DROP TRIGGER "BuildResource_native_data_guard" ON "BuildResource";
DROP TABLE "BuildNativeDataRecord";
DROP FUNCTION zoebuild_meter_native_data_record();
DROP FUNCTION zoebuild_guard_native_data_owner();
DROP FUNCTION zoebuild_guard_native_data_resource();
DROP FUNCTION zoebuild_guard_native_data_project();
DROP INDEX "BuildResource_native_data_project_key";
DELETE FROM "BuildResource" WHERE type='database' AND provider='zoebuild-native-data-v1';
COMMIT;
