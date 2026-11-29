-- Optional prices typed when an item is added (used to pre-fill the price on a new sale or purchase line).
ALTER TABLE "Product" ADD COLUMN "purchasePrice" DECIMAL(14,2);
ALTER TABLE "Product" ADD COLUMN "salePrice" DECIMAL(14,2);
