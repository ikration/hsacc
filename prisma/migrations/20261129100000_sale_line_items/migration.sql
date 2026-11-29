-- Additive only: optional item, quantity, unit and price on value-based sale lines.
ALTER TABLE "SaleValueLine" ADD COLUMN "item" TEXT;
ALTER TABLE "SaleValueLine" ADD COLUMN "qty" DECIMAL(12,3);
ALTER TABLE "SaleValueLine" ADD COLUMN "unit" TEXT;
ALTER TABLE "SaleValueLine" ADD COLUMN "rate" DECIMAL(14,4);
