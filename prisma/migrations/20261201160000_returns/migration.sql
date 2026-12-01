-- Sales and purchase returns (additive): a flag and a link to the sale / purchase returned from.
ALTER TABLE "Voucher" ADD COLUMN "isReturn" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Voucher" ADD COLUMN "returnOfId" INTEGER;
CREATE INDEX "Voucher_returnOfId_idx" ON "Voucher"("returnOfId");
ALTER TABLE "Voucher" ADD CONSTRAINT "Voucher_returnOfId_fkey" FOREIGN KEY ("returnOfId") REFERENCES "Voucher"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- On a sales return made from a sale entered by value: the original value line it returns from.
ALTER TABLE "SaleValueLine" ADD COLUMN "returnOfLineId" INTEGER;
