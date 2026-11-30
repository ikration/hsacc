-- Additive only: manual cost / margin on sales. No existing amount, cost, stock, cash or party figure changes.

-- Value-based sale lines: whether the cost (or margin) was typed. The "cost" column keeps feeding the
-- group stock value exactly as before; profit reports only use it when costEntered is true.
ALTER TABLE "SaleValueLine" ADD COLUMN "costEntered" BOOLEAN NOT NULL DEFAULT true;

-- Before this change a line saved without a margin was stored with cost = sales value (no cost typed).
-- Those lines are marked Cost Pending; their stored values stay as they are. Day-end retail totals
-- always required a margin, so they keep counting as entered.
UPDATE "SaleValueLine" l SET "costEntered" = false
FROM "Voucher" v
WHERE v."id" = l."voucherId" AND l."cost" = l."sales" AND l."sales" > 0
  AND COALESCE(v."note", '') <> 'Day-end retail total';

-- Item-wise sale lines: the cost of the line typed at the sale (quantity × cost price), or NULL = Cost Pending.
-- The existing "cost" column (weighted average from purchases, used for stock value) is not touched.
ALTER TABLE "VoucherLine" ADD COLUMN "enteredCost" DECIMAL(14,2);
