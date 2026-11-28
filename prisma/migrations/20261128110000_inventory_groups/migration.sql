-- Additive only: new columns, tables and indexes. No existing data is changed or removed.
-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "code" TEXT;

-- AlterTable
ALTER TABLE "ProductGroup" ADD COLUMN     "active" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "SaleLine" ADD COLUMN     "cost" DECIMAL(14,2),
ADD COLUMN     "groupId" INTEGER,
ADD COLUMN     "sales" DECIMAL(14,2);

-- AlterTable
ALTER TABLE "VoucherLine" ADD COLUMN     "groupId" INTEGER;

-- CreateTable
CREATE TABLE "ProductGroupChange" (
    "id" SERIAL NOT NULL,
    "productId" INTEGER NOT NULL,
    "fromGroupId" INTEGER,
    "toGroupId" INTEGER,
    "effectiveDate" DATE NOT NULL,
    "userId" INTEGER NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductGroupChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockDay" (
    "productId" INTEGER NOT NULL,
    "date" DATE NOT NULL,
    "openingQty" DECIMAL(14,3) NOT NULL,
    "openingValue" DECIMAL(16,2) NOT NULL,
    "inQty" DECIMAL(14,3) NOT NULL,
    "inValue" DECIMAL(16,2) NOT NULL,
    "avgCost" DECIMAL(16,4) NOT NULL,
    "adjQty" DECIMAL(14,3) NOT NULL,
    "adjValue" DECIMAL(16,2) NOT NULL,
    "soldQty" DECIMAL(14,3) NOT NULL,
    "costOfSales" DECIMAL(16,2) NOT NULL,
    "sales" DECIMAL(16,2) NOT NULL,
    "closingQty" DECIMAL(14,3) NOT NULL,
    "closingValue" DECIMAL(16,2) NOT NULL,

    CONSTRAINT "StockDay_pkey" PRIMARY KEY ("productId","date")
);

-- CreateIndex
CREATE INDEX "ProductGroupChange_productId_effectiveDate_idx" ON "ProductGroupChange"("productId", "effectiveDate");

-- CreateIndex
CREATE INDEX "StockDay_date_idx" ON "StockDay"("date");

-- CreateIndex
CREATE INDEX "AuditLog_at_idx" ON "AuditLog"("at");

-- CreateIndex
CREATE INDEX "DayCredit_dayClosingId_idx" ON "DayCredit"("dayClosingId");

-- CreateIndex
CREATE INDEX "DayCredit_partyId_idx" ON "DayCredit"("partyId");

-- CreateIndex
CREATE INDEX "DayReceipt_dayClosingId_idx" ON "DayReceipt"("dayClosingId");

-- CreateIndex
CREATE INDEX "DayReceipt_accountId_idx" ON "DayReceipt"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "Product_code_key" ON "Product"("code");

-- CreateIndex
CREATE INDEX "Product_groupId_idx" ON "Product"("groupId");

-- CreateIndex
CREATE INDEX "SaleLine_dayClosingId_idx" ON "SaleLine"("dayClosingId");

-- CreateIndex
CREATE INDEX "SaleLine_groupId_idx" ON "SaleLine"("groupId");

-- CreateIndex
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

-- CreateIndex
CREATE INDEX "Voucher_date_idx" ON "Voucher"("date");

-- CreateIndex
CREATE INDEX "Voucher_accountId_idx" ON "Voucher"("accountId");

-- CreateIndex
CREATE INDEX "Voucher_toAccountId_idx" ON "Voucher"("toAccountId");

-- CreateIndex
CREATE INDEX "VoucherLine_voucherId_idx" ON "VoucherLine"("voucherId");

-- CreateIndex
CREATE INDEX "VoucherLine_groupId_idx" ON "VoucherLine"("groupId");

-- AddForeignKey
ALTER TABLE "ProductGroupChange" ADD CONSTRAINT "ProductGroupChange_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockDay" ADD CONSTRAINT "StockDay_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Backfill: remember the group each existing line's product has today.
UPDATE "VoucherLine" vl SET "groupId" = p."groupId" FROM "Product" p WHERE vl."productId" = p."id" AND vl."groupId" IS NULL;
UPDATE "SaleLine" sl SET "groupId" = p."groupId" FROM "Product" p WHERE sl."productId" = p."id" AND sl."groupId" IS NULL;
-- StockDay and SaleLine cost/sales are filled by the app on first start (they are calculated values).
