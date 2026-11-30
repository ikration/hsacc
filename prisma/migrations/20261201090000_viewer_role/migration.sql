-- Additive only: a read-only "Viewer" login role. No existing row changes.
-- Wholesale day-end totals need no new table: like retail day-end totals they are sales by value
-- (Voucher + one SaleValueLine), so every report, balance and PDF already handles them.
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'VIEWER';
