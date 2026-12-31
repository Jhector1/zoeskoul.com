BEGIN;
CREATE TABLE "ZoeHostingNonce" (
  nonce uuid PRIMARY KEY,
  expires timestamptz(6) NOT NULL
);
CREATE INDEX "ZoeHostingNonce_expires_idx" ON "ZoeHostingNonce"(expires);
REVOKE ALL ON "ZoeHostingNonce" FROM PUBLIC;
COMMIT;
