-- Read through psql -XAtw -v ON_ERROR_STOP=1. Include every record, even failures.
SELECT json_agg(json_build_object(
  'name', migration_name, 'checksum', checksum,
  'state', CASE WHEN finished_at IS NOT NULL AND rolled_back_at IS NULL
                THEN 'applied' ELSE 'invalid' END
) ORDER BY migration_name) FROM public._prisma_migrations;
