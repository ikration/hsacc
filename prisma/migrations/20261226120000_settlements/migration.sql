-- Which invoices a receipt was received against. Additive: nothing existing is changed.
-- CreateTable
CREATE TABLE "Settlement" (
    "id" SERIAL NOT NULL,
    "receiptId" INTEGER NOT NULL,
    "saleId" INTEGER NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Settlement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Settlement_saleId_idx" ON "Settlement"("saleId");

-- CreateIndex
CREATE UNIQUE INDEX "Settlement_receiptId_saleId_key" ON "Settlement"("receiptId", "saleId");

-- AddForeignKey
ALTER TABLE "Settlement" ADD CONSTRAINT "Settlement_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "Voucher"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Settlement" ADD CONSTRAINT "Settlement_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Voucher"("id") ON DELETE CASCADE ON UPDATE CASCADE;

