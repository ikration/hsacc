-- Old invoices marked as received without a receipt. Additive: nothing existing is changed.
-- AlterTable
ALTER TABLE "Voucher" ADD COLUMN "closedAmount" DECIMAL(14,2) NOT NULL DEFAULT 0;
ALTER TABLE "Voucher" ADD COLUMN "closedAt" TIMESTAMP(3);
