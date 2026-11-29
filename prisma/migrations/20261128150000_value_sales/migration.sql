-- Additive only: new tables for value-based sales, sales ledgers, narration templates and group stock counts.
-- Existing data is not changed. Starter ledgers and narrations (shop terms from the WhatsApp chats) are inserted
-- only if missing; the owner can edit or hide them in Settings.

-- CreateTable
CREATE TABLE "SalesLedger" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "channel" "Channel",
    "groupId" INTEGER,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "SalesLedger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NarrationTemplate" (
    "id" SERIAL NOT NULL,
    "text" TEXT NOT NULL,
    "channel" "Channel",
    "groupId" INTEGER,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "useCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NarrationTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SaleValueLine" (
    "id" SERIAL NOT NULL,
    "voucherId" INTEGER NOT NULL,
    "groupId" INTEGER NOT NULL,
    "ledgerId" INTEGER,
    "narration" TEXT NOT NULL,
    "sales" DECIMAL(14,2) NOT NULL,
    "cost" DECIMAL(14,2) NOT NULL,

    CONSTRAINT "SaleValueLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GroupStockCount" (
    "id" SERIAL NOT NULL,
    "groupId" INTEGER NOT NULL,
    "date" DATE NOT NULL,
    "value" DECIMAL(14,2) NOT NULL,
    "note" TEXT,
    "createdById" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GroupStockCount_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SalesLedger_name_key" ON "SalesLedger"("name");

-- CreateIndex
CREATE UNIQUE INDEX "NarrationTemplate_text_key" ON "NarrationTemplate"("text");

-- CreateIndex
CREATE INDEX "SaleValueLine_voucherId_idx" ON "SaleValueLine"("voucherId");

-- CreateIndex
CREATE INDEX "SaleValueLine_groupId_idx" ON "SaleValueLine"("groupId");

-- CreateIndex
CREATE INDEX "GroupStockCount_groupId_date_idx" ON "GroupStockCount"("groupId", "date");

-- AddForeignKey
ALTER TABLE "SalesLedger" ADD CONSTRAINT "SalesLedger_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "ProductGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NarrationTemplate" ADD CONSTRAINT "NarrationTemplate_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "ProductGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SaleValueLine" ADD CONSTRAINT "SaleValueLine_voucherId_fkey" FOREIGN KEY ("voucherId") REFERENCES "Voucher"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SaleValueLine" ADD CONSTRAINT "SaleValueLine_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "ProductGroup"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SaleValueLine" ADD CONSTRAINT "SaleValueLine_ledgerId_fkey" FOREIGN KEY ("ledgerId") REFERENCES "SalesLedger"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupStockCount" ADD CONSTRAINT "GroupStockCount_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "ProductGroup"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Starter sales ledgers
INSERT INTO "SalesLedger" ("name", "channel") VALUES
  ('Retail counter sales', 'RETAIL'),
  ('Wholesale sales', 'WHOLESALE')
ON CONFLICT ("name") DO NOTHING;

-- Starter narrations; linked to a group when a group of that name exists
INSERT INTO "NarrationTemplate" ("text", "channel", "groupId")
SELECT t.text, t.channel::"Channel", (SELECT g."id" FROM "ProductGroup" g WHERE lower(g."name") = lower(t.grp) LIMIT 1)
FROM (VALUES
  ('Daily counter sales', 'RETAIL', NULL),
  ('Khaad maal', NULL, 'Khaad'),
  ('Net maal', NULL, 'Net'),
  ('Filter maal', NULL, 'Filter'),
  ('Filter jhola', NULL, 'Filter'),
  ('Bags maal', NULL, 'Bags'),
  ('Duffle maal', NULL, 'Bags'),
  ('Pitto and tracking bags', NULL, 'Bags'),
  ('China fashion folding', NULL, 'Bags'),
  ('Hood', NULL, 'Bags'),
  ('Dhaari', NULL, 'Dhaari'),
  ('Tiffin', NULL, 'Tiffin'),
  ('Denim', NULL, 'Denim'),
  ('Undergarments (Vimal / Rajshree)', NULL, 'Undergarments'),
  ('All maal (mixed goods)', NULL, NULL),
  ('Other goods', NULL, NULL)
) AS t(text, channel, grp)
ON CONFLICT ("text") DO NOTHING;
