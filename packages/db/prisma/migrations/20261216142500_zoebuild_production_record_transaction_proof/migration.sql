-- Platform-only operation evidence, never application records or credentials.
ALTER TABLE "BuildProductionRecordInsertReceipt"
 ADD COLUMN "recoveryBinding" VARCHAR(64),
 ADD COLUMN "transactionProof" TEXT,
 ADD CONSTRAINT "zoebuild_prod_record_proof_check" CHECK (
   ("recoveryBinding" IS NULL AND "transactionProof" IS NULL) OR
   ("recoveryBinding" IS NOT NULL AND "transactionProof" IS NOT NULL AND length("transactionProof") BETWEEN 1 AND 512)
 );
