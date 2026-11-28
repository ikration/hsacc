-- Additive only: a new entry type (SALE), new tables, new nullable columns and indexes. Nothing existing is changed.
-- AlterEnum
ALTER TYPE "VoucherType" ADD VALUE 'SALE';

-- AlterTable
ALTER TABLE "Voucher" ADD COLUMN     "channel" "Channel",
ADD COLUMN     "discount" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "importBatchId" INTEGER;

-- AlterTable
ALTER TABLE "VoucherLine" ADD COLUMN     "cost" DECIMAL(14,2),
ADD COLUMN     "rate" DECIMAL(14,4);

-- CreateTable
CREATE TABLE "VoucherPayment" (
    "id" SERIAL NOT NULL,
    "voucherId" INTEGER NOT NULL,
    "accountId" INTEGER NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,

    CONSTRAINT "VoucherPayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImportBatch" (
    "id" SERIAL NOT NULL,
    "source" TEXT NOT NULL,
    "summary" JSONB NOT NULL,
    "userId" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "undoneAt" TIMESTAMP(3),

    CONSTRAINT "ImportBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DailySalesTotal" (
    "id" SERIAL NOT NULL,
    "date" DATE NOT NULL,
    "channel" "Channel" NOT NULL,
    "sales" DECIMAL(14,2) NOT NULL,
    "profit" DECIMAL(14,2) NOT NULL,
    "accountId" INTEGER,
    "note" TEXT,
    "sourceKey" TEXT NOT NULL,
    "importBatchId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DailySalesTotal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "VoucherPayment_voucherId_idx" ON "VoucherPayment"("voucherId");

-- CreateIndex
CREATE INDEX "VoucherPayment_accountId_idx" ON "VoucherPayment"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "DailySalesTotal_sourceKey_key" ON "DailySalesTotal"("sourceKey");

-- CreateIndex
CREATE INDEX "DailySalesTotal_date_idx" ON "DailySalesTotal"("date");

-- CreateIndex
CREATE INDEX "DailySalesTotal_importBatchId_idx" ON "DailySalesTotal"("importBatchId");

-- CreateIndex
CREATE INDEX "Voucher_importBatchId_idx" ON "Voucher"("importBatchId");

-- CreateIndex
CREATE INDEX "Voucher_channel_date_idx" ON "Voucher"("channel", "date");

-- AddForeignKey
ALTER TABLE "Voucher" ADD CONSTRAINT "Voucher_importBatchId_fkey" FOREIGN KEY ("importBatchId") REFERENCES "ImportBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoucherPayment" ADD CONSTRAINT "VoucherPayment_voucherId_fkey" FOREIGN KEY ("voucherId") REFERENCES "Voucher"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoucherPayment" ADD CONSTRAINT "VoucherPayment_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DailySalesTotal" ADD CONSTRAINT "DailySalesTotal_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DailySalesTotal" ADD CONSTRAINT "DailySalesTotal_importBatchId_fkey" FOREIGN KEY ("importBatchId") REFERENCES "ImportBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

