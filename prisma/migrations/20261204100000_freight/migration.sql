-- Freight / transportation charges on sales and purchases (additive): added to the bill total
-- (Voucher.amount), never to the line amounts.
ALTER TABLE "Voucher" ADD COLUMN "freight" DECIMAL(14,2) NOT NULL DEFAULT 0;
