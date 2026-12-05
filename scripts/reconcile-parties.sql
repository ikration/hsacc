-- Husaini Shop: reconciliation figures for the Parties update.
-- READ-ONLY: it only SELECTs; it changes nothing. Run it in the Neon SQL editor BEFORE the update and
-- again AFTER it, and compare the two results line by line. Every line must be the same.
-- (Works on the database both before and after the update.)
WITH v AS (SELECT * FROM "Voucher" WHERE "status" = 'ACTIVE'),
party_net AS (
  SELECT
    COALESCE((SELECT SUM("openingBalance") FROM "Party"), 0)
    + COALESCE((SELECT SUM("amount" - "paidAmount") FROM v WHERE "type" = 'SALE' AND "partyId" IS NOT NULL), 0)
    + COALESCE((SELECT SUM("amount") FROM "DayCredit"), 0)
    - COALESCE((SELECT SUM("amount") FROM v WHERE "type" = 'RECEIPT' AND "partyId" IS NOT NULL), 0)
    + COALESCE((SELECT SUM("amount") FROM v WHERE "type" = 'PAYMENT' AND "partyId" IS NOT NULL), 0)
    - COALESCE((SELECT SUM("amount" - "paidAmount") FROM v WHERE "type" = 'PURCHASE' AND "partyId" IS NOT NULL), 0) AS net
),
acct AS (
  SELECT a."id", a."name",
    a."openingBalance"
    + COALESCE((SELECT SUM("amount") FROM v WHERE "type" = 'RECEIPT' AND "accountId" = a."id"), 0)
    - COALESCE((SELECT SUM("amount") FROM v WHERE "type" IN ('PAYMENT', 'EXPENSE', 'TRANSFER') AND "accountId" = a."id"), 0)
    - COALESCE((SELECT SUM("paidAmount") FROM v WHERE "type" = 'PURCHASE' AND "accountId" = a."id"), 0)
    + COALESCE((SELECT SUM("amount") FROM v WHERE "type" = 'TRANSFER' AND "toAccountId" = a."id"), 0)
    + COALESCE((SELECT SUM("amount") FROM "DayReceipt" WHERE "accountId" = a."id"), 0)
    + COALESCE((SELECT SUM("sales") FROM "DailySalesTotal" WHERE "accountId" = a."id"), 0)
    + COALESCE((SELECT SUM(p."amount") FROM "VoucherPayment" p JOIN v ON v."id" = p."voucherId" WHERE p."accountId" = a."id"), 0) AS balance
  FROM "Account" a
)
SELECT "n", "check", "value" FROM (
  SELECT 1 AS n, 'Entries in total (incl. cancelled)' AS "check", (SELECT COUNT(*) FROM "Voucher")::text AS "value"
  UNION ALL SELECT 2, 'Highest entry ID', COALESCE((SELECT MAX("id") FROM "Voucher"), 0)::text
  UNION ALL SELECT 3, 'Sales: count / total / received at sale', (SELECT COUNT(*) || ' / ' || COALESCE(SUM("amount"), 0) || ' / ' || COALESCE(SUM("paidAmount"), 0) FROM v WHERE "type" = 'SALE')
  UNION ALL SELECT 4, 'Purchases: count / total / paid with purchase', (SELECT COUNT(*) || ' / ' || COALESCE(SUM("amount"), 0) || ' / ' || COALESCE(SUM("paidAmount"), 0) FROM v WHERE "type" = 'PURCHASE')
  UNION ALL SELECT 5, 'Receipts: count / total', (SELECT COUNT(*) || ' / ' || COALESCE(SUM("amount"), 0) FROM v WHERE "type" = 'RECEIPT')
  UNION ALL SELECT 6, 'Payments: count / total', (SELECT COUNT(*) || ' / ' || COALESCE(SUM("amount"), 0) FROM v WHERE "type" = 'PAYMENT')
  UNION ALL SELECT 7, 'Expenses: count / total', (SELECT COUNT(*) || ' / ' || COALESCE(SUM("amount"), 0) FROM v WHERE "type" = 'EXPENSE')
  UNION ALL SELECT 8, 'Transfers: count / total', (SELECT COUNT(*) || ' / ' || COALESCE(SUM("amount"), 0) FROM v WHERE "type" = 'TRANSFER')
  UNION ALL SELECT 9, 'Day-end credit to parties: count / total', (SELECT COUNT(*) || ' / ' || COALESCE(SUM("amount"), 0) FROM "DayCredit")
  UNION ALL SELECT 10, 'Day totals (imported): count / total', (SELECT COUNT(*) || ' / ' || COALESCE(SUM("sales"), 0) FROM "DailySalesTotal")
  UNION ALL SELECT 11, 'Item lines: count / qty / value', (SELECT COUNT(*) || ' / ' || COALESCE(SUM("qty"), 0) || ' / ' || COALESCE(SUM("amount"), 0) FROM "VoucherLine")
  UNION ALL SELECT 12, 'Value sale lines: count / sales / cost', (SELECT COUNT(*) || ' / ' || COALESCE(SUM("sales"), 0) || ' / ' || COALESCE(SUM("cost"), 0) FROM "SaleValueLine")
  UNION ALL SELECT 13, 'Stock value now (latest day per item)', (SELECT COALESCE(SUM(s."closingValue"), 0)::text FROM "StockDay" s JOIN (SELECT "productId", MAX("date") AS d FROM "StockDay" GROUP BY "productId") m ON m."productId" = s."productId" AND m.d = s."date")
  UNION ALL SELECT 14, 'Stock qty now (latest day per item)', (SELECT COALESCE(SUM(s."closingQty"), 0)::text FROM "StockDay" s JOIN (SELECT "productId", MAX("date") AS d FROM "StockDay" GROUP BY "productId") m ON m."productId" = s."productId" AND m.d = s."date")
  UNION ALL SELECT 15, 'Cash accounts: balance', (SELECT COALESCE(SUM(acct.balance), 0)::text FROM acct JOIN "Account" a ON a."id" = acct."id" WHERE a."type" = 'CASH')
  UNION ALL SELECT 16, 'Bank / UPI accounts: balance', (SELECT COALESCE(SUM(acct.balance), 0)::text FROM acct JOIN "Account" a ON a."id" = acct."id" WHERE a."type" <> 'CASH')
  UNION ALL SELECT 17, 'Party records (customers + suppliers)', (SELECT COUNT(*)::text FROM "Party")
  UNION ALL SELECT 18, 'Party opening balances: total', (SELECT COALESCE(SUM("openingBalance"), 0)::text FROM "Party")
  UNION ALL SELECT 19, 'All parties: net balance (+ receivable (In))', (SELECT net::text FROM party_net)
  UNION ALL SELECT 20, 'Entries linked to a party', (SELECT COUNT(*)::text FROM "Voucher" WHERE "partyId" IS NOT NULL)
  UNION ALL SELECT 21, 'Entries pointing to a missing party (must be 0)', (SELECT COUNT(*)::text FROM "Voucher" v2 WHERE v2."partyId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Party" p WHERE p."id" = v2."partyId"))
  UNION ALL SELECT 22, 'Credit sales without a party (must be 0)', (SELECT COUNT(*)::text FROM v WHERE "type" = 'SALE' AND "partyId" IS NULL AND "amount" > "paidAmount" AND COALESCE("note", '') NOT LIKE 'Day-end wholesale total%')
  UNION ALL SELECT 23, 'Receipts / payments without a party (must be 0)', (SELECT COUNT(*)::text FROM v WHERE "type" IN ('RECEIPT', 'PAYMENT') AND "partyId" IS NULL)
) t ORDER BY "n";
