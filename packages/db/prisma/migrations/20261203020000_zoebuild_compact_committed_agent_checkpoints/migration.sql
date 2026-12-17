-- Keep the original migration checksum stable for databases that already
-- recorded commit outcomes. Retire only payloads with a committed receipt.
BEGIN;
SET LOCAL lock_timeout = '10s';
UPDATE "ZoeBuildAgentCheckpoint"
SET "stagedFileCount" = 0, "keyId" = '', nonce = '', tag = '', ciphertext = ''
WHERE phase = 'proposal-ready'
  AND "commitOutcome"->'format' = '1'::jsonb
  AND "commitOutcome"->'sourceVersion' = to_jsonb("sourceVersion"::bigint + 1)
  AND "commitOutcome"->>'editsSha256' ~ '^[a-f0-9]{64}$'
  AND jsonb_typeof("commitOutcome"->'nativeMediaApplied') = 'boolean'
  AND ciphertext <> '';
COMMIT;
