# Parties update: migration, backup and rollback

## What was found

Customers and suppliers were **already one table** (`Party`, with `type` CUSTOMER / SUPPLIER / BOTH). Every sale, purchase, receipt, payment (`Voucher.partyId`) and day-end wholesale credit (`DayCredit.partyId`) already points to it. So the update needs **no data to move**: no IDs change, no entry is copied, nothing is renamed or deleted. Party names are unique in the database, so no two records have exactly the same name; records that may be the same business (same mobile, similar name) are only *listed* for the owner to check.

## What the migration does (`prisma/migrations/20261130090000_unified_parties`)

Only adds, every statement `IF NOT EXISTS` (running it twice changes nothing; a test checks this):

- `Party`: optional `contactPerson`, `whatsapp`, `email`, `address`, `category`, `notes`, and `mergedIntoId` (set only when the owner confirms a merge).
- New table `PartyMerge`: one row per confirmed merge, listing every moved entry ID, so Undo restores it exactly.
- Two indexes.

It runs automatically on the next production deploy (`scripts/build.mjs` → `prisma migrate deploy`), inside a transaction.

## Steps on the live database

1. **Backup branch in Neon** (as done before): Neon console → your project → Branches → *Create branch* from `main`, name it `before-parties-2026-11-30`. This is an instant full copy.
2. **Figures before**: Neon → SQL Editor (on `main`) → paste `scripts/reconcile-parties.sql` → Run → download or screenshot the 23 lines. The query only reads.
3. Merge the pull request. Vercel deploys and applies the migration.
4. **Figures after**: run the same SQL again (or open Parties → Check figures in the portal). Every line must be the same as in step 2. The checks on the portal page must all say OK.
5. Optional: Parties → Possible duplicates. Merge only pairs you are sure are the same business. Each merge can be undone.

## Rollback

- **App only** (database is fine): in Vercel → Deployments, *Promote to production* the previous deployment. The extra columns and table are ignored by the old version, so it works on the new database as it is.
- **Database**: the added columns hold nothing until someone types contact details or merges. If ever needed, run:

  ```sql
  DROP TABLE IF EXISTS "PartyMerge";
  ALTER TABLE "Party" DROP COLUMN IF EXISTS "contactPerson", DROP COLUMN IF EXISTS "whatsapp",
    DROP COLUMN IF EXISTS "email", DROP COLUMN IF EXISTS "address", DROP COLUMN IF EXISTS "category",
    DROP COLUMN IF EXISTS "notes", DROP COLUMN IF EXISTS "mergedIntoId";
  DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261130090000_unified_parties';
  ```

  Undo any merges first (party page → Undo merge), otherwise the merged records stay inactive with their entries on the kept party.
- **Full restore**: Neon → Branches → `before-parties-2026-11-30` → *Restore* / reset `main` from it (loses anything entered after the backup).

## What the reconciliation checks

Counts and totals of all entries, sales, purchases, receipts, payments, expenses, transfers, day-end credit, item and value lines, stock quantity and value, cash and bank balances, party count, opening balances and the net of all parties; plus: no entry points to a missing party, every credit sale and every receipt / payment is linked to a party. The portal page also checks that the app's party balances equal the database total and that To receive − To pay = net for every party.
