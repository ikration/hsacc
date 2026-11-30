-- Unified Parties: one master list for customers and suppliers.
--
-- Customers and suppliers were already stored in one table ("Party", with type CUSTOMER / SUPPLIER /
-- BOTH), and every sale, purchase, receipt, payment and day-end credit already points to it by
-- "partyId". So nothing is moved, renamed or deleted here: party IDs, transaction IDs, numbers,
-- amounts and dates stay exactly as they are.
--
-- This migration only ADDS:
--   * optional contact details on Party (contact person, WhatsApp, email, address, category, notes)
--   * "mergedIntoId": set only when the owner confirms that two records are the same business
--   * "PartyMerge": a log of each confirmed merge, listing every moved entry, so a merge can be undone
--
-- Every statement uses IF NOT EXISTS, so running it again changes nothing.
-- Rollback (only if ever needed; no business data lives in these columns until someone types it):
--   DROP TABLE IF EXISTS "PartyMerge";
--   ALTER TABLE "Party" DROP COLUMN IF EXISTS "contactPerson", DROP COLUMN IF EXISTS "whatsapp",
--     DROP COLUMN IF EXISTS "email", DROP COLUMN IF EXISTS "address", DROP COLUMN IF EXISTS "category",
--     DROP COLUMN IF EXISTS "notes", DROP COLUMN IF EXISTS "mergedIntoId";

ALTER TABLE "Party" ADD COLUMN IF NOT EXISTS "contactPerson" TEXT;
ALTER TABLE "Party" ADD COLUMN IF NOT EXISTS "whatsapp" TEXT;
ALTER TABLE "Party" ADD COLUMN IF NOT EXISTS "email" TEXT;
ALTER TABLE "Party" ADD COLUMN IF NOT EXISTS "address" TEXT;
ALTER TABLE "Party" ADD COLUMN IF NOT EXISTS "category" TEXT;
ALTER TABLE "Party" ADD COLUMN IF NOT EXISTS "notes" TEXT;
ALTER TABLE "Party" ADD COLUMN IF NOT EXISTS "mergedIntoId" INTEGER;

CREATE INDEX IF NOT EXISTS "Party_phone_idx" ON "Party"("phone");
CREATE INDEX IF NOT EXISTS "Party_mergedIntoId_idx" ON "Party"("mergedIntoId");

CREATE TABLE IF NOT EXISTS "PartyMerge" (
    "id" SERIAL NOT NULL,
    "fromPartyId" INTEGER NOT NULL,
    "intoPartyId" INTEGER NOT NULL,
    "voucherIds" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
    "dayCreditIds" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
    "fromOpening" DECIMAL(14,2) NOT NULL,
    "intoOpeningBefore" DECIMAL(14,2) NOT NULL,
    "fromTypeBefore" "PartyType" NOT NULL,
    "intoTypeBefore" "PartyType" NOT NULL,
    "userId" INTEGER NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "undoneAt" TIMESTAMP(3),
    CONSTRAINT "PartyMerge_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "PartyMerge_fromPartyId_idx" ON "PartyMerge"("fromPartyId");
CREATE INDEX IF NOT EXISTS "PartyMerge_intoPartyId_idx" ON "PartyMerge"("intoPartyId");
