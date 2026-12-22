-- Administrator support operations reserve and settle metered AI without ever
-- debiting the customer wallet. The acting administrator is recorded on the
-- reservation; the reservation carries zero allocations and acts as the
-- separate provider-cost record for support operations.
BEGIN;
ALTER TABLE "AiCreditReservation" ADD COLUMN "adminSupportByUserId" TEXT;
CREATE INDEX "AiCreditReservation_adminSupportByUserId_idx" ON "AiCreditReservation"("adminSupportByUserId");
COMMIT;
