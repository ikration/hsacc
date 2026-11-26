# Husaini Shop Portal

Daily shop accounting for Husaini Shop: purchases, item-wise daily closing (sales, stock, profit), receipts, payments, expenses, party balances and reports. Currency INR.

Built with Next.js 15 (App Router, TypeScript), PostgreSQL + Prisma, server-side money logic with decimal.js.

## How the numbers work

- Balances, stock and profit are never stored. They are always calculated from the entries, so an edit anywhere flows through automatically.
- Stock uses weighted average cost per product per day:
  `avg = (opening value + purchase value) / (opening qty + purchase qty)`; `Closing = Opening + Purchases + Adjustments − Sales`.
- End-of-day sales per product can be typed as sales amount, profit, margin % (on selling price) or markup % (on cost).
- Days close in order. A closed day locks stock entries for that date. The owner can reopen a day (with a reason); later closed days are recalculated and the differences are logged.
- Every create, edit, cancel, close and reopen is in the History (audit log) with before/after values.
- Staff can edit money entries for `staffEditDays` days (Settings, default 7). Owner-only: reopen, cancel, opening stock, settings, accounts, users.

## Local development

Requirements: Node 20+, PostgreSQL 14+.

```bash
cp .env.example .env          # set DATABASE_URL
npm install
npm run db:migrate            # creates tables
npm run dev                   # http://localhost:3000
```

First visit goes to `/setup` to create the owner login. Setup also creates a Cash account and default expense categories.

### Demo data (never on the live database)

```bash
# DATABASE_URL must point to a database whose name contains demo/dev/test, and it must be empty
npm run seed:demo
```

Demo logins: `owner` / `owner1234`, `staff` / `staff1234`. The shop name shows "(DEMO DATA)". The script refuses to run on any other database.

### Tests

Tests run against a throwaway database named `hs_test` (the setup refuses any other name and wipes it each run).

```bash
# set TEST_DATABASE_URL=postgresql://user:pass@localhost:5432/hs_test (default hs:hs@localhost)
npm test
```

## Deploying

### 1. Database

Create a managed PostgreSQL database (Neon, Supabase, or any Postgres host). Copy its connection string.

### 2. Hosting (pick one)

**Vercel** (simplest): import this repo, set the env var `DATABASE_URL`, deploy. Build command is already `prisma generate && next build`. Note that Vercel's free Hobby plan is for non-commercial use; a shop should use the Pro plan or a VPS.

**VPS** (e.g. a small Ubuntu server):

```bash
git clone https://github.com/ikration/hsacc && cd hsacc
echo 'DATABASE_URL=postgresql://...' > .env
npm ci
npm run db:migrate
npm run build
npm start                     # port 3000; put nginx/Caddy with HTTPS in front, run with pm2 or systemd
```

### 3. Migrations on every update

Run `npm run db:migrate` before starting a new version. It only applies new migrations and never drops data. Do not use `prisma migrate reset` or `db push --force-reset` on the live database.

### 4. First run

Open the site, create the owner at `/setup`, then in Settings add bank/UPI accounts, staff users, products and parties. Enter opening stock (Stock → Adjust → Opening stock) and opening party balances on the go-live date.

### 5. Backups

- Turn on the database provider's point-in-time recovery if available.
- Also run `scripts/backup.sh` daily (cron) to keep gzip dumps for 30 days. Store them privately; never commit them.

```bash
DATABASE_URL=postgresql://... BACKUP_DIR=/var/backups/hs ./scripts/backup.sh
```

## Environment variables

| Name | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | yes | PostgreSQL connection string |

## Go-live checklist

- [ ] Live database is separate from any demo/dev database
- [ ] HTTPS enabled
- [ ] Owner account created with a strong password
- [ ] Opening stock and opening balances entered and checked
- [ ] Daily backup running and one restore tested
- [ ] Repository is private
