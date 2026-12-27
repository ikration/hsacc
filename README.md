# Husaini Shop Portal

Daily shop accounting for Husaini Shop: retail and wholesale sales, purchases and stock, customer and supplier accounts, receipts, payments, expenses, cash & bank, reports and a daily PDF report. Currency INR.

Built with Next.js 15 (App Router, TypeScript), PostgreSQL + Prisma, server-side money logic with decimal.js.

## How the numbers work

- Balances, stock and profit are never stored. They are always calculated from the entries, so an edit anywhere flows through automatically.
- Stock uses weighted average cost per product per day:
  `avg = (opening value + purchase value) / (opening qty + purchase qty)`; `Closing = Opening + Purchases + Adjustments − Sales`.
- End-of-day sales per product can be typed as sales amount, profit, margin % (on selling price) or markup % (on cost).
- Days close in order. A closed day locks stock entries for that date. The owner can reopen a day (with a reason); later closed days are recalculated and the differences are logged.
- Every create, edit, cancel, close and reopen is in the History (audit log) with before/after values.
- Staff can edit money entries for `staffEditDays` days (Settings, default 7). Owner-only: reopen, cancel, opening stock, settings, accounts, users.

## Inventory groups

- Every item belongs to one group (Stock → Groups). Purchases, sales, adjustments and opening stock can't be saved for an item without a group, and the group chosen on screen must match the item's group.
- Each purchase and sale line stores the group it was saved with, and group changes are recorded, so moving an item later doesn't rewrite old reports.
- Stock → Items without a group lists older items to fix. Stock → Import items adds many items at once from Excel (name, group, unit, code) and skips names or codes that already exist.
- Reports → Group-wise shows opening stock, purchases, sales, cost of goods sold, gross profit, margin and closing stock by group, for a day, a range, or split daily, monthly or yearly. Click a group to see its items, and an item to see it day by day.

## Look and navigation

- One design system across the portal and the app: one brand colour (navy, from the logo); blue for sales, purple for purchases, green for money in, orange for money out; light surfaces with hairline dividers; simple line icons (`src/components/icons.tsx`).
- Phone: a bottom bar with Home, Sales, Purchase, Payments and More, and a New button at the top for any entry. Desktop: a side menu grouped into Daily entries, Accounts, Business and Owner.
- Entry forms add and edit items in a popup (`src/components/sheet.tsx`), list them as clean rows, and keep the total and Save at the bottom of the screen.
- Branding: the browser tab, bookmarks and home-screen icon use the HS mark (`src/app/favicon.ico`, `src/app/icon.png`, `src/app/apple-icon.png`, `public/icons/`). Screens use `hs-logo.png`, the logo cropped on a transparent background, so it sits on any background without a white box. `logo.png` (white background) is kept for PDFs and printing.
- Login page: a navy backdrop with the shop's goods (bags, backpack, duffle, fabric roll, tiffin, price tag, ₹ coin, bill) as thin line icons drifting slowly behind the card; CSS-only, fewer icons on phones, still for reduced motion (`src/components/auth-page.tsx`).
- App look (1.0.17): one sober style on every screen. White pages; lists, menus and sections are flat rows with hairline dividers (no boxed cards); one accent colour (navy), with green / orange only for money in / out and amounts due; icons sit in quiet grey circles; status is small text (red only when unpaid). Names typed in capitals are shown in Title Case in lists (display only). The main action of the Sales and Purchase tabs (New sale / New purchase) is a floating button at the bottom right; day-end totals and returns are chips above the search. The Android app caps the phone's font size at 112% so a large system font doesn't make names wrap (`MainActivity.java`).
- App screens show the main figures and actions first; the rest is in sections that open with a tap (`Fold` in `mobile/src/ui.tsx`). A closed section shows its key figure on its header, and the app remembers which sections were left open. Home: Today (open), Balances, Last 7 days, Latest entries. Sales / Purchase: New sale first, then day-end totals and returns in one row. Payments: date, reference and purpose in one section (date is today unless changed); this month's PDF in its own section. Sale details: payment split and cost / profit in one section. Party statement: period choice and the Dr / Cr key in sections. More: the web portal pages in one section.

## Sales

Sales are recorded by value, the way the shop works: no need to list every walk-in customer's items.

- **Daily Sales → + Retail sale**: the day's counter sales, one line per group (or ledger/narration): group (required), ledger, narration, sales value, and margin ₹, cost ₹ or margin % (whichever is easier). Cost, profit and margin % are worked out. Payment breakup: each cash/bank account plus credit; it must add up to the sales value (the difference is shown; "Rest in cash" / "Rest on credit" fill it). Credit needs a customer.
- **+ Wholesale sale**: customer (required), several narration lines (e.g. Khaad maal, Net maal, Bags maal), each with group, value and margin; received in cash/bank and the outstanding goes on the customer's account.
- **Narrations**: pick from the list (most used first, filtered by group) or type your own; tick "Save this narration" to keep it. Owner: Settings → Ledgers & narrations to add, edit or hide narrations and sales ledgers. Starter narrations come from the shop's WhatsApp terms.
- **Day-end retail total** (Sales → + Day-end retail total, also in the New menu and the app's Sales tab): for days when each sale isn't written down. Type the full day's sales, pick the group (remembered) and the margin (% or ₹); bank / UPI received is typed, the rest is cash. It is saved as a retail sale by value with one line, quantity 1, price = the day's sales.
- **Item-wise entry** is still there as an option ("Item-wise entry (exact stock)") when you do know the items and quantities; those reduce item quantities exactly.
- **Sale type can be changed later**: Edit sale has a Retail / Wholesale choice (not on day-end totals), and the app's sale details have **Change to Wholesale / Retail**. Only the type changes: amounts, stock, the party's account, cash / bank and day totals stay as they are; the sale's returns follow it, value lines move to the new type's sales ledger, and the change is in the History ("Retail → Wholesale"). Wholesale needs a party. Server: `setSaleChannel` and the edit paths of `saveSale` / `saveValueSale` in `src/lib/actions.ts`; app API: `POST /api/mobile/sales/[id]`.
- Editing a sale replaces its effects; cancelling (owner) reverses them. Receipts reduce what a customer owes and are never counted as sales.
- Sales history filters by retail/wholesale, dates, customer, group, item or narration, and sale number.

## Daily closing page

- `/closing/:date`: the day's figures in one panel, then **Items sold** (grouped, one line per item with quantity and value boxes for retail and wholesale), **Money received**, **Wholesale on credit** and a note. The bar at the bottom always shows whether sales and money match, with Save draft and Close day.
- Below 1280 px wide (phones, tablets) items are a plain list; tap an item to type its sale.
- A closed or locked day shows what was sold, the money, and the stock movement of the day.
- The date control (`src/components/day-nav.tsx`) opens a date picked from the calendar at once; a typed date opens with Enter.

## Stock with value-based sales

- Purchases stay item-wise. Item quantities change only with purchases, adjustments and item-wise sales.
- A value-based sale takes its cost off its group's stock value (Stock shows items value, value-based sales cost and the group's stock value).
- **Group stock count** (Stock → Group stock count): enter a group's counted stock value on a date; from then on that group's value starts from the count ("Counted" instead of "Estimated").

## Cost & margin on sales (manual)

Purchases aren't complete enough to work out profit, so the cost is typed when the sale is recorded. It is always optional.

- Every sale line (portal retail / wholesale by value, item-wise, and the Android app's items) has a folded **Cost & Margin (optional)** section: Cost price, Profit and Margin %. Type any one; the other two fill in. With a quantity, cost and profit are per unit (or tap Line total). The section stays open for the next lines once opened.
- Line sales = qty × selling price; line cost = qty × cost price; profit = sales − cost; margin % = profit ÷ sales × 100.
- A line without a cost is **Cost pending**: never taken as zero cost, never shown as 100% profit. Cost, profit and margin % everywhere are worked out on the sales with a cost entered only, and pending sales are shown apart ("Profit incomplete").
- The bottom of the sale form shows Total sales, Total cost (entered), Total profit and Profit margin, plus what is pending. The sale page shows the same; edit the sale to add a cost later.
- **Reports → Sales profit**: Total sales, Total cost entered, Gross profit, Gross profit margin %, Sales with cost entered, Sales pending cost entry; Sales-wise, Item-wise or Party-wise, filtered by dates, retail/wholesale, party, item and cost status (entered / pending). Screen, PDF (marked internal) and Excel.
- **Dashboard → Sales margin**: revenue, cost entered, gross profit, margin %, cost-pending sales, a sales vs cost vs profit chart, and a warning when the profit is incomplete.
- Invoices and receipts (PDF and print) never show cost, profit or margin.
- Data: `SaleValueLine.costEntered` and `VoucherLine.enteredCost` (migration `20261130150000_manual_sale_cost`, additive). Old value lines saved without a margin (cost = sales) are marked Cost pending; old item-wise sales are Cost pending (the stock average cost is still used for stock value, not for profit). Stock, cash, bank, party balances, receipts and payments are unchanged. Calculations: `src/lib/margin.ts` (copied to `mobile/src/margin.ts`), reports: `src/lib/sale-profit.ts`.

## Receipts against invoices

- When money is received from a party, the receipt form (portal and app 1.0.39) lists their unpaid invoices. Tick the ones it is for, change the amounts, or tap **Oldest first**. With no amount typed, it follows the ticked invoices. One receipt can cover several invoices and an invoice can take several receipts; anything left over is **on account** (old balance or advance), and it is allowed to choose none.
- Shown on the receipt and its voucher PDF, the invoice page and invoice PDF (received later, balance due), the receipts list, the party page (Unpaid invoices), the statement ("Money received against S-0007"), the daily report's receipt remarks, and **Reports → Invoice-wise receipts**. The sales list and the app show Paid / Partial with later receipts counted.
- Due on an invoice = total − received at the sale − returns not refunded − receipts settled on it − what was marked as received. More than the due, or more than the receipt, is refused.
- A saved receipt's invoices can be changed on its page (**Change invoices**). Editing, returning from or cancelling an invoice releases what no longer fits, back on account; cancelling a receipt makes its invoices due again. All of it is in the History.
- **Receipts saved before this**: **Match money on account, oldest invoice first** on the party page, or for all parties (owner) under Reports → Invoice-wise receipts. The opening balance and old day-closing credit take their share first.
- **Close old invoices as received** (owner; Receipts → **Close old invoices**, the party page and Reports → Invoice-wise receipts, or **Mark as received** on one invoice): for bills whose money came before invoice-wise settlement. Tick invoices, whole parties or all up to a date. They then show as paid everywhere, with "Marked as received" on the invoice and in the report. No receipt is made, and cash, bank, party balances and sales figures don't change: if the money was never entered as a receipt, the party's account still shows it. **Closed as received** on the same page reopens them. Old money on account is not matched to newer invoices while it covers closed ones. If a closed invoice is later raised, or a receipt settled on it is cancelled, the extra is due. Data: `Voucher.closedAmount` / `closedAt` (migration `20261227120000_close_invoices`, additive).
- Data: table `Settlement` (receipt, sale, amount; migration `20261226120000_settlements`, additive). It never changes balances, cash / bank or a sale's own `paidAmount`. Code: `src/lib/settlements.ts`; the ticking rules are `src/lib/settle-pick.ts` (copied to `mobile/src/settle-pick.ts`). Shop Agent receipts are saved on account.

## Payment record of credit parties (who pays on time)

- **Where**: Reports → **Credit parties: who pays on time** (PDF, Excel, WhatsApp; also a button on Parties), a line on each party's page, and in the app (1.0.41) Parties or More → **Who pays on time** and each party's statement. Best payers first; filter Good payers / Late payers / Too early to say.
- For each party with a credit bill in the last 12 months (or the dates chosen; older bills count while unpaid): bills paid on time, average days to pay (by amount), sold on credit, overdue now, owes now, last paid.
- **Fast** = paid within 7 days on average, **on time** = within 30 days of the bill date; the owner changes both under Settings → Shop (`payFastDays`, `payOnTimeDays`). Good payer (fast or on time): at least 80% of finished bills on time and nothing overdue. Below 50% on time is Pays late, the rest Sometimes late. A finished bill is one paid in full (up to 1% left over is ignored) or unpaid past the limit; with fewer than 2 finished bills and nothing overdue it is Too early to say.
- A receipt settled against an invoice counts for that invoice; money on account goes to the opening balance first, then the oldest bill, so it doesn't matter whether old receipts were matched. Goods returned without a bill also clear the oldest bill. The opening balance has no bill date and is never timed. Purchases from the same party are not set off.
- Nothing is stored and no figure changes. Code: `src/lib/pay-record.ts`, app API: `GET /api/mobile/pay-record`.

## Freight / transportation

- Sales (item-wise, retail / wholesale by value, and the app's invoice) and purchases (portal and app) have **+ Add freight / transport** under the items, next to the discount. The freight is added to the bill total: the party's balance, money received / paid, the invoice PDF ("Freight / transport" line above the grand total) and the statement ("Wholesale sale (incl. freight 250.00)") all include it.
- It is not added to the line amounts, so stock value, sales of goods, cost, profit and margin stay on the goods alone. Sales summaries show it apart (`salesSummary().freight`) so cash / bank / credit still add up.
- Data: `Voucher.freight` (migration `20261204100000_freight`, additive, 0 for older entries).

## Signature on invoices

- Sales invoice PDFs (and receipt vouchers) print the shop's signature above "For Husaini Shop" by default. The image is `public/signature.png` (transparent background); replace that file to change it.

## Sales returns and purchase returns

- **App**: Sales → **Sales return**, Purchase → **Purchase return** (a return without a bill: party and items as on a new entry). Or open a sale / purchase and tap **Return items**: party, sale type, items and the prices actually charged (after any discount) are filled in with every item at its full quantity, so a full return is one tap on Save; − / + or typing change the quantity. Refund: **Full refund** (cash / bank, the method used last time) or **Adjust in account** (the default when the bill was on credit).
- A return is saved as a SALE / PURCHASE with every quantity and amount negative (`Voucher.isReturn`, numbered **SR-0001** / **PR-0001**, `returnOfId` = the bill it came from; migration `20261201160000_returns`, additive). So stock, party balances, cash & bank, day totals, the daily report and every report net it off with no special cases. A refund is a negative payment at the sale / purchase.
- Nothing more than is left on the bill can be returned (earlier returns are counted). A walk-in return must be refunded in full. Returns can't be edited: the owner cancels it and it is entered again. A bill with active returns can't be cancelled until its returns are.
- Statements show a sales return as a credit line and its refund as a separate debit line (the other way round for purchases). Cash books show refunds on the side the money moved. App Home: Sales and Purchases are net of returns (shown under them); Money in / out count refunds on their own lines.
- Portal: returns are tagged in the sales and purchase lists, their pages link to the bill (and the bill lists its returns), PDFs are "Sales Return (Credit Note)" / "Purchase Return (Debit Note)". Saving: `saveReturn` in `src/lib/actions.ts`, what is left: `src/lib/returns.ts`, app API: `/api/mobile/returns`.

## Daily report

Dashboard → **Download Daily Report** → pick a date. The PDF always has 4 pages: retail sales (group, ledger, narration, value, cost, profit, margin), wholesale sales (customer, group, narration, value, cost, profit, received, outstanding), payment receipts, and the cash & bank flow (opening + in − out = closing, transfers shown apart). It is built from database totals for that one day. Page 1 opens with a **Day summary**: retail and wholesale sales with their share of the day (%), cost, gross profit and margin %, and the total; the retail and wholesale tables both have a Margin column (gross profit ÷ sales with a cost entered). The app downloads the same PDF (`/api/mobile/pdf?doc=dailyreport&date=`).

**Wholesale by payment**: how much wholesale was sold in cash, in bank / UPI and on credit. It is at the top of page 2 of the daily report, in **Reports → Wholesale: cash, bank, credit** (day by day for any period, PDF and Excel) and in the app's Date-wise sales (the period and each day). Cash and bank are only what was paid with the sale; the rest of the bill is credit and stays credit here after the customer pays, because that money is a receipt. Freight is included in the bill and returns are taken off. Old daily closings without the cash / bank split and imported day totals with no account show as "Cash / bank not recorded". Each figure is underlined and opens the parties who bought that way (app 1.0.40: a party opens its bills, a bill opens the sale; portal: `/reports?tab=wholesalepay&pay=cash|bank|credit`, with PDF and Excel). Entries without a party, such as imported day totals, are listed as "No party recorded", so the list adds up to the figure. Code: `src/lib/wholesale-pay.ts`. App API: `/api/mobile/wholesale-parties`.

## PDF export

Every PDF comes from one shared template (`src/lib/pdf/template.ts`): the shop header (logo, name, address, phone, WhatsApp, email, website, GSTIN) on every page, the document title, number and date, tables that continue over pages with their column headings repeated, totals, the footer note / terms, and "Page x of y".

- **Settings → Shop Profile / Business Details** (owner): shop name, address, phone, WhatsApp, email, website, GST number, other details and footer note, plus upload / replace / remove the logo (PNG or JPG, up to 1 MB, kept in the database). Without an uploaded logo the default `public/logo.png` is used. Changes apply to every PDF made afterwards.
- **Export PDF** buttons: sales, purchases, payments & receipts, expenses (lists with the screen's filters, plus a PDF link on every row), each sale/purchase invoice and receipt/payment/expense/transfer voucher, stock (with group summary), item stock movement, stock adjustments, party balances (receivables, payables), party statements, cash & bank summary, cash/bank books, and every Reports tab with its dates and filters. The daily report uses the same header and footer.
- File names: `HusainiShop_SalesInvoice_S-0001.pdf`, `HusainiShop_Sales_2026-11.pdf`, `HusainiShop_StockReport_2026-11-29.pdf` (from the shop name in Settings).
- All of them are served by `/api/pdf?doc=…` and need a logged-in user.

## Share on WhatsApp (JPEG or PDF)

- Every place with an Export PDF button (each entry, party statement, lists, stock, cash & bank, reports, daily report) also has a **WhatsApp** button. It asks **JPEG picture** or **PDF file**. A JPEG has one picture per page (up to 30 pages; longer reports go as PDF). The picture is made from the same PDF, so both always match.
- **App (1.0.34)**: the WhatsApp button is in the top bar of every invoice, purchase, return, receipt, payment, party statement, the Parties list, Inventory and an item, and with every PDF. It opens WhatsApp (or WhatsApp Business; it asks when both are installed) on the party's chat when they have a number. That uses an undocumented WhatsApp feature: with no earlier chat, WhatsApp shows its contact list. In the app (1.0.37) every document has one row of buttons: **View** in words, then Download, Share and WhatsApp as icons (`PdfActions` in `mobile/src/pdf.tsx`). The plain **Share** icon also asks JPEG or PDF, then opens the phone's share menu. Code: `mobile/src/share.tsx`, `WhatsAppPlugin.java` (pages drawn with Android's own `PdfRenderer`).
- **Portal**: on a phone the browser's share menu opens with the file. On a computer WhatsApp can't be handed a file, so a one-page picture is copied (paste it in the chat with Ctrl + V) and anything else is downloaded to attach. Code: `src/components/whatsapp-share.tsx`, `src/lib/pdf-images.ts` (pdf.js, loaded only when used).

## Mobile numbers

- Party mobile and WhatsApp numbers have a country code box (+91 unless changed) and a number box that types as 00000-00000. They are saved as `+91 98260-12345` (`src/lib/phone.ts`, copied to `mobile/src/phone.ts`). Older numbers are kept as they are until the party is saved again; searching finds a number however it is typed.
- **Check on WhatsApp** appears once the number is complete and opens it in WhatsApp, which says so if the number isn't on WhatsApp. WhatsApp has no official way for an app to look this up by itself.

## Party statement periods

- The statement (portal party page, app → More → Parties → a party, and the PDF) shows one period: **This month** by default, or Last month, This year, All time, or a Custom period (From date, To date, Apply filter). `src/lib/period.ts` (copied to `mobile/src/period.ts`).
- Opening balance = the balance carried forward to the From date (never reset to zero), then the period's entries, then the closing balance on the To date. An empty period shows opening = closing.
- The PDF shows "Statement Period: dd-mm-yyyy to dd-mm-yyyy", the opening balance, the period's entries and the closing balance, and its file name carries the dates.
- Invoices and money taken with them are separate lines: a sale is one Debit (Out) line, and money received at the sale is its own Credit (In) **Receipt** line "Received at sale against S-0007" (a purchase paid with it: a Purchase credit line and a Payment debit line against the bill). No line carries both a debit and a credit. The money itself stays on the sale record, so cash, bank and every report count it once, exactly as before; old sales show the same split without any record being changed.

## Parties (customers and suppliers in one list)

Every customer, supplier, shop or business is one record in **Parties** (side menu → Accounts → Parties; More → Parties in the app). A party's role (Customer, Supplier or Both) is only a label: any party can be chosen on a sale, purchase, receipt or payment. Old `/customers` and `/suppliers` links open Parties with the matching filter.

- **Party details**: name, role, contact person, mobile, WhatsApp, email, address, town, category, notes, opening balance (Receivable: they owe us / Payable: we owe them) and Active / Inactive. Saving refuses a second party with the same name (ignoring case, spaces and punctuation) and asks before saving one with the same mobile number or a very similar name.
- **To receive and To pay are kept apart** for each party, never just a net figure:
  - To receive = opening (if they owed us) + sales on credit (incl. day-end wholesale credit) − receipts
  - To pay = opening (if we owed them) + purchases on credit − payments
  - money received or paid with the sale / purchase itself is taken off that sale / purchase only; an advance (one side below zero) moves to the other side, and two advances cancel. Net = To receive − To pay, the same figure as the old single balance.
  - Example: sell 10,000, buy 7,000, they pay 2,000, we pay 1,000 → To receive 8,000, To pay 6,000, Net receivable 2,000.
- **Party profile** (`/parties/:id`): To receive / To pay, total sales, purchases, received, paid, contact and opening balance, and one combined **statement** with Date, Transaction no., Type, Description, Debit, Credit and Running balance (Dr = to receive, Cr = to pay). Filters: all / sales / purchases / receipts / payments and a date range (with the balance brought forward). Statement PDF and Excel use the same filters.
  - Debit (Out): goods sold to them or money paid to them. Credit (In): money received from them or goods bought from them. A sale paid at the counter shows both on one line and leaves the balance unchanged.
- **Receipt / payment** screens show the party's To receive and To pay before the amount is typed.
- **Possible duplicates** (owner, Parties → Possible duplicates): pairs with the same mobile number or a similar name. Nothing is merged automatically: the owner picks which name to keep and ticks a confirmation. A merge points the other record's entries to the kept party (entry IDs, numbers, amounts and dates unchanged), adds the opening balances together, and keeps the other record (inactive, marked as merged, never deleted). Every merge is logged entry by entry and can be undone from the party's page.
- **Check figures** (owner, Parties → Check figures): read-only reconciliation (counts and totals of sales, purchases, receipts, payments, cash, bank, stock, party balances) plus checks that every credit sale, receipt and payment is linked to a party and that To receive − To pay equals the net for every party. The same query is in `scripts/reconcile-parties.sql` for the Neon SQL editor. See `docs/parties-migration.md`.
- **Reports**: Party ledger, Party outstanding, Receivables, Payables (as at the To date), Party-wise sales, Party-wise purchases, Receipts by party, Payments by party and Party-wise wholesale profit, each with dates, search and PDF / Excel.
- **Dashboard**: Receivables, Payables, Net position, top parties to receive from and to pay, and recent party transactions.

## WhatsApp import

Settings → **Import WhatsApp** (owner). Pick the exported Purchase, Sales and Receipts & Payments chats (.zip or .txt). The review screen shows what was found, the messages that are unclear (not imported, never guessed), the items with suggested groups, the customer/supplier names (similar spellings suggested as one), and which account the money went to.

- Every message has a fingerprint, so importing the same or a longer export again adds only the new messages.
- Nothing existing is changed. Purchases in closed days and purchases that look already entered by hand are skipped and listed.
- The sales chat has only day totals (retail/wholesale sales and margin), so they are stored as day totals, shown as "Day total (not split by group)" in reports.
- Each import is listed with an Undo that removes only what it added.

## Speed

- Stock and profit per item per day are stored in `StockDay` and recalculated only for the items and dates a save touches. The first start after upgrading builds this table from the existing entries; it can always be rebuilt from them.
- Report totals are added up in the database. Lists only send the columns they show.
- Put the Vercel functions in the same region as the database (Vercel → Settings → Functions → Function Region). A database in Asia with functions in the US adds a delay to every query.

## Android app

`mobile/` is the Husaini Shop Android app (React + Capacitor). Its bottom bar has Home (today's sales, money in and out, cash and bank, what is outstanding, stock value, the last 7 days of sales as one bar per day split into retail and wholesale, and the latest entries, from `/api/mobile/summary`), Sales, Purchase, Payments (payments and receipts) and More (receipts, Parties with each one's To receive, To pay and statement, links to the portal's inventory, reports and accounts, the signed-in user and log out). Pull down on Home, Sales, Purchase, Payments, Parties or a statement to refresh it. It works on the same database as the portal through `/api/mobile/*`:

- Login uses the portal's users and passwords. The app gets a session token (same `Session` table, 30 days, removed on logout) and sends it as `Authorization: Bearer …`. Only the app's own origin is allowed by CORS.
- Saving calls the portal's own `saveSale` (item-wise, so item stock goes down), `savePurchase` and `saveMoney`, so stock, customer/supplier accounts, cash & bank, closing locks, staff limits, history and reports work exactly as in the portal. Each entry carries a key, so a double tap or a retry never saves twice.
- Item and customer/supplier search happen on the server (50/40 results at a time); the phone never downloads the whole list.
- An unsaved invoice is kept on the phone until it is saved or discarded.

Screen sizes: the app adapts to Android Display size and Font size (rows wrap instead of cutting text, grids drop to one column, buttons grow with their text, the bottom bar grows). Tapping the app icon again, or More while on More, opens More's main menu; portal links open in the browser's own task so reopening the app never lands on a portal page.

**Stock reminder** (app 1.0.36): a bar on Home, in the app and the portal, when items are low on stock (at or under the item's "Low stock alert at" level) or below zero; the two are counted apart, and it is red when anything is below zero, otherwise orange. Tapping it opens those items. An item with its level left at 0 is only reported when it goes below zero. Counting: `stockAlerts` in `src/lib/ledger.ts`, sent with `/api/mobile/summary`.

**Date-wise sales** (app 1.0.33; Home → Today → Date-wise sales & profit, also More → Reports): pick Today, Yesterday, Last 7 days, This month, Last month or a Custom From / To date (remembered). Shows total sales, gross profit and margin %, retail and wholesale with their share of sales (%) and profit, average a day, best day, a day-by-day bar chart (retail / wholesale), and one card per day with retail %, wholesale % and margin %. Tap a day for its retail / wholesale / total table and its Daily Report PDF; the period's Daily sales & profit PDF is at the bottom. Profit and margin only count sales with a cost entered (Cost pending is flagged). Server: `src/lib/daily-sales.ts`, `GET /api/mobile/sales-by-date?from=&to=`. Reports → Daily sales & profit (portal and PDF) also shows retail / wholesale margin and share.

Build: GitHub Actions (`.github/workflows/android.yml`) builds the APK on every push that changes `mobile/` and puts it on the `android-latest` release. Locally: `cd mobile && npm ci && npm run android`, then open `mobile/android` in Android Studio. `VITE_API_URL` sets the server (default `https://hsacc.vercel.app`).

For Google Play and stable updates, add repository secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD`; the workflow then builds a signed release APK and an `.aab` for Play. Without them it builds a test APK signed with the fixed test key in `mobile/android/app/test-signing.keystore`, so each test build installs over the previous one (only for testing; Play needs the release key).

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

**Vercel with a Vercel database** (no terminal needed):

1. In Vercel, click **Add New → Project**, pick the `hsacc` GitHub repo, click **Deploy**. (The first deploy may fail because there is no database yet. That is fine.)
2. Open the project, go to **Storage → Create Database → Neon (Postgres)**, accept, choose a region near you (e.g. Mumbai/Singapore), and **Connect** it to this project for all environments.
3. Go to **Deployments**, open the menu on the latest one and click **Redeploy**.
4. Open your site address and go to `/setup` to create the owner login.

The build applies database migrations automatically (`scripts/build.mjs`, production deploys only). It reads `DATABASE_URL` (or `POSTGRES_PRISMA_URL` / `POSTGRES_URL`) and uses `DATABASE_URL_UNPOOLED` for migrations when present. Vercel's free Hobby plan is for non-commercial use; a shop should use the Pro plan or a VPS.

**VPS** (e.g. a small Ubuntu server):

```bash
git clone https://github.com/ikration/hsacc && cd hsacc
echo 'DATABASE_URL=postgresql://...' > .env
npm ci
npm run build                 # also applies migrations
npm start                     # port 3000; put nginx/Caddy with HTTPS in front, run with pm2 or systemd
```

### 3. Migrations on every update

On Vercel this happens on every production deploy. Elsewhere `npm run build` (or `npm run db:migrate`) does it. It only applies new migrations and never drops data. Do not use `prisma migrate reset` or `db push --force-reset` on the live database.

### 4. First run

Open the site, create the owner at `/setup`, then in Settings add bank/UPI accounts, staff users, products and parties. Enter opening stock (Stock → Adjust → Opening stock) and opening party balances on the go-live date.

### 5. Backups

- Turn on the database provider's point-in-time recovery if available.
- Also run `scripts/backup.sh` daily (cron) to keep gzip dumps for 30 days. Store them privately; never commit them.

```bash
DATABASE_URL=postgresql://... BACKUP_DIR=/var/backups/hs ./scripts/backup.sh
```

## AI shop assistant (Google Gemini)

Opened with the **Shop Agent** button: an animated AI orb. In the app (1.0.24) it is in the middle of the bottom bar (Home, Sales, Agent, Purchase, Payments); More moved to the header, beside Refresh on Home and at the right of the Sales, Purchase and Payments headers. In the portal it is next to New on phones and top right of every page on desktop. Speak or type in English, Hindi or Hinglish: "Rahul ko do Commander bag diye, 850 each, payment cash mein mil gaya", "How much did we sell today?", "Who owes us the most?", "ABC ko 5000 cash diye".

- **AI is off for now: questions are answered by direct database queries.** The switch is `aiEnabled` in `Setting` (`src/lib/ai/switch.ts`), off unless the owner turns it on under **Settings → Shop Agent usage** (in History). While it is off nothing is sent to Gemini (`callModel` refuses first), voice messages are answered with "please type", and no `GEMINI_API_KEY` is needed. All the AI code described below is kept and works as before once switched on; the direct queries still answer first.
  - **Reading a question** (`words.ts`, `direct.ts`): spellings and dates are read first, then names from the books, then fixed patterns choose one of the predefined read operations (`ops.ts`, `direct-ops.ts`), which use the reports' own calculations. Every word must be understood. Otherwise it says it has no answer and offers questions that work; it never guesses. A name that isn't clearly in the books is asked about ("Did you mean …"), and a number in a name must be the same number. Owner-approved phrases and saved queries work without AI too. The user's permissions are checked as before.
  - **Question log** (owner, `/settings/question-log`; `question-log.ts`): every message with its answer, the query that ran, its filters, rows, query time, total time and result (answered, not answered, failed). **Analysis** shows the questions not answered yet, the most asked questions, most used queries and slowest answers. Download as CSV. Kept in `AiTurn` with two new nullable columns, `query` and `queryMs` (migration `20261224120000_ai_turn_query_log`, additive).
  - **Adding a question**: add its wording to `direct.ts` (and an operation in `direct-ops.ts` if the figure is new) and a line to `tests/ai-direct-routing.test.ts`.
- **Two stages, always.** The assistant only *prepares* an entry and shows it (party, items, quantities, prices, total, payment, status). It is saved only when you tap **Confirm**, or say "yes, save it" to an entry already shown. Edit = say or type the change ("quantity teen kar do"), which replaces the shown entry. Cancel discards it. Stock adjustments, cancelling entries and opening balances need a tap; a spoken yes is not enough.
- **What it can do**: sales (item-wise, retail or wholesale, discount, freight, cash / bank / UPI / credit / part paid), purchases, money received from and paid to parties, expenses, cash / bank transfers, the day-end retail total, sales and purchase returns against a bill, new and changed parties, new items, stock adjustments and cancelling an entry (owner). Questions: sales for any period, best sellers, profit and margin (says when costs are pending), purchases, receipts, payments, expenses, stock and low stock, stock movement, stock value, party balances and statements, who owes the most / whom we owe, cash and bank balances, any entry by its number.
- **Gemini only picks the operation.** The app keeps a fixed list of operations (`src/lib/ai/ops.ts`): read ones use the reports' own calculations (`src/lib/ai/data.ts`); entry ones check everything against the database and work out totals with decimals (`src/lib/ai/drafts.ts`); saving runs the app's own `saveSale`, `savePurchase`, `saveMoney`, ... with the user's own login and permissions, so stock, balances, closing locks, staff limits and History work as for a manual entry. Gemini returns only an operation name and its parameters. It never gets the schema, customer, item or account lists, past messages or any figures, and results are never sent back to it: replies are built by the app from templates (English or Hinglish). No SQL, no direct writes. It never assumes a price or a payment that wasn't said, and never says "saved" unless the save returned a number.
- **Rules first, then one small call.** Common questions ("aaj ki sale", "cash kitna hai", "Rahul ka balance", "Rahul ka number", "Commander bag stock", "Commander bag ka rate", "aaj ke bills", "S-12", "yes" / "cancel") and plain typed entries ("Rahul ko 2 Commander bag 850 cash diye", "sold 2 Commander bag to Rahul at 850", "Rahul ne 500 upi se diye", "paid 5000 to ABC", "rent ka kharcha 5000 cash") are handled by the app (`src/lib/ai/router.ts`) with no Gemini call at all; an entry only uses names the books already have and is still only prepared for Confirm. Answers to the agent's own questions ("850 each", "cash", "udhaar", "2" to pick from a list) fill in the unfinished request kept on the server (`AiTurn.state`), also without Gemini. Everything else, voice included, takes one Gemini call with one compact function (`act`, whose `op` is one of the approved operations, listed one line each in the instruction). When a name matches several records the app lists them and you pick; when it matches none it says so and never invents one.
- **Approximate names, learned names.** Items and parties are found from rough names (`src/lib/ai/match.ts`): short forms ("med" = Medium), word order, spacing, double letters, small typos and Hindi script ("सादा मेड"), so "filter sada med" finds "Filter Sada Medium". Just an item's name shows its details. When nothing is close enough it offers the nearest names ("Did you mean …"). When someone picks from a list, the words they said are remembered for that record (`AiAlias`, migration `20261206140000_ai_alias`, additive), so next time they find it directly, without AI. While an answer is on its way the agent shows changing words (Understanding…, Checking your books…, …) in the portal and in the app (1.0.27).
- **Shop Agent Learning** (owner, Settings → Shop Agent Learning; `src/lib/ai/learning.ts`). Every message is logged in its conversation, in order (`AiTurn.seq`), with what came of it (answered, asked, prepared, saved, cancelled, failed, not understood), whether it corrected an entry on screen, and the tokens used. Only transcripts are kept (never recordings), text that looks like a password or key is removed before saving, and transcripts older than the retention setting are blanked. **Analyse & Improve Shop Agent** reads only the messages since the last successful run, groups them into phrase patterns ("{item} ka maal kitna pada hai" → `get_stock`), keeps counts across runs (`AiLearnPattern`) and proposes phrases that keep needing Gemini (`AiSuggestion`). Each proposal is checked first: existing operation only, specific enough, reads every past example the same way Gemini did, catches no other instruction, no registry clash. Instructions Gemini couldn't map are listed as "needs a code change". Approved phrases go into the database registry (`AiCommand`, every version kept, switch off / roll back), which is checked before Gemini (route `learned`). They can only start existing operations; entries still need Confirm and permissions. Only one run at a time (unique lock), one per period (`cycleKey`), a stuck run is closed as failed after 15 minutes and can be retried without moving the date. The gap between runs is a setting (`aiLearnGapDays`, 0 for now; 15 later). Optional auto-approval of validated question phrases (`aiLearnAuto`, off). The page shows measured figures (last 15 days vs the 15 before, messages answered by learned phrases) separately from projected savings. Every run, approval, rejection and switch is in History. Migration `20261206150000_ai_learning` (additive).
- **Learning straight away.** When the app's own rules can't answer a typed or spoken question and Gemini understands it, the wording is saved at once as a registry phrase (source `auto`, `learnFromAnswer` in `learning.ts`) after the same checks as a reviewed suggestion, so the next time that wording, with any real item or party, is answered without Gemini. Only questions are learned this way; entries wait for review. Switch it off with `aiInstantLearn` (Learning page settings); learned phrases can be switched off or rolled back like any other. The Learning page also lists every conversation, from the phone app and the portal, in order.
- **Checking answers against questions** (`src/lib/ai/quality.ts`). Each answer is judged, without AI, from what the user did next: said it was wrong ("galat", "ye nahi pucha"), asked the same thing again in other words within 3 minutes and needed a different kind of answer, or got nothing useful (not understood, failed, nothing found). Asking again with more detail for the same kind of answer is not counted. The verdict is kept on the message (`AiTurn.quality`, `qualityWhy`). A learned phrase that gave a wrong answer is counted (`AiCommand.bad`) and switches itself off after 2 (audited). When a rephrase got the right answer, the first wording is taught that answer: straight away for questions when instant learning is on (source `corrected`, replacing the wrong phrase; corrected phrases are checked before the fixed rules, so they can also fix a rule's wrong answer), otherwise as a suggestion to approve. Each analysis judges every message since the last run and lists the wrong answers, what fixed them and what was switched off; the Learning page shows "Answers that looked wrong". Migration `20261206190000_ai_answer_quality` (additive).
- **Answering the question that was asked.** The shop-wide rules (sales, expenses, udhaar, cash, profit …) answer only when every word of the message is one they understand (`KNOWN` in `router.ts`); a message that also names a party or item goes to the named rules or to Gemini, so "Rahul ko kitni sale hui" lists Rahul's sales instead of the shop's total, "Zubair ne kitna diya" shows his receipts, "Zubair ko kitna dena hai" his balance, "Commander bag kitne me becha" its rates and "chai ka kharcha" goes to Gemini. `tests/ai-router.test.ts` checks 72 everyday questions.
- **Chat history, answer buttons, listen.** Past chats come back from the log (`src/lib/ai/history.ts`, `GET /api/mobile/assistant/history[?id=]`): the open chat reopens with Shop Agent (app and portal), and "Past chats" lists earlier ones, each with its entries in their current state. When the agent asks a question with options (which item / party / account, how it was paid) the answers are buttons to tap (`choices` in the reply). Every message has a small speaker to hear it read out. App 1.0.28.
- **Compact answers.** List answers (top sellers, Receivable / Payable, stock, cash and bank, collections, receipts and payments, sales and purchase lists, party search, approved saved queries) also come as a small table (`table` in the reply: `head`, `columns`, at most 10 `rows`, `more`). The apps show the one-line head and the table, with figures right-aligned; saved queries show only the name column, the sorted column(s) and up to three figures in all. `brief` is the reply without the lines the table shows, and the speaker reads only that. `reply` keeps the full text for older app versions. When Gemini asks a question it can offer 2–5 answers (`clarify.options`), shown as buttons; the tapped answer stays marked. Tables and buttons are kept on the log row (`AiTurn.view`, additive) and come back with past chats. App 1.0.29. Every row (up to 200) is sent with the table; `show` says how many are visible until "Show N more" is tapped, which opens the full list in place ("Show less" folds it). "show all", "sab dikhao", "poori list" open it straight away. `more` counts rows that were not sent. App 1.0.30.
- **Received and pending on sales.** "Aaj ki sale" (and any period) answers with the sales, how much was received with them (cash, bank / UPI) and how much is pending (udhaar). "Date wise / day wise / har din ki sale" (`get_sales_by_day`, `salesSummaryByDay` in ledger.ts, at most 62 days) gives one row per day: Sales, Received, Pending; the days add up to the period's totals. Right after a sales answer, "out of which how much received and pending" / "usme kitna mila kitna baaki" repeats it for the same sales without Gemini, and Gemini is told the previous question so other follow-ups keep their period. Pending is what was not paid at the time of sale; receipts settled against bills later are not counted here (see Reports → Invoice-wise receipts, or Receivable for what parties owe now).
- **AI Learning Centre** (owner, `/ai-learning-centre`; replaces the Shop Agent Learning page and its Analyse button). Three tabs: **Learning history** (every question, the answer, the operation and accounting modules, corrections, what was learned), **AI-generated suggestions** (title, description, why, modules, the query logic in words and as JSON, a sample from the real data, confidence, date; Preview, Edit, Approve & Activate, Reject) and **Active queries & knowledge** (approved queries with activation date, last run, uses, status; edit, deactivate, reactivate; business rules; learned wordings).
  - **Queries are definitions, not SQL** (`src/lib/ai/query-engine.ts`): one of seven datasets (items, item groups, sales lines, purchase lines, parties, money entries, daily totals) built from the app's own read functions (stock at average cost, Profit report lines, party balances, Daily report), then only filter / group / add up / sort / limit, with a period. Every dataset, field, operator and limit is checked before a query runs; nothing can be written. Every run is logged (`AiQueryLog`).
  - **Suggestions in the background** (`src/lib/ai/learning-centre.ts`): after a Shop Agent answer, at most every 6 hours and without delaying the reply, it studies the new messages (the earlier analysis: patterns, wrong answers, fixes), tries a catalogue of shop questions (dead stock, margins, group sales, outstanding, payables, profit, trends …) on the real data and proposes the ones that find something (ranked by how often similar questions were asked), and sends only the questions Shop Agent couldn't answer, with the list of datasets (never the data), to Gemini once to propose definitions, each checked and tried before it is shown. The same query is never proposed twice (`dedupeKey`). "Check for new suggestions now" runs it at once.
  - **Approve & Activate** checks the definition, verifies every field, confirms the owner's permission, runs it on the real data and shows the output, then saves it to the registry (`AiQuery`, audited) and Shop Agent uses it at once: matching questions are answered from it without Gemini (route `query`), and Gemini can pick it by key (operation `approved_report`). Instructions in chat such as "always show wholesale separately" become proposed knowledge (`AiKnowledge`); approved rules are given to Gemini with each question.
  - Migration `20261206210000_ai_learning_centre`: four new tables, nothing changed in existing ones.
- **Daily AI limit.** At most 20 messages a day (shop-wide, India time) may use Gemini; messages the app answers itself are free and keep working after the limit. The owner changes the number (0 turns Gemini off) or resets today's count under **Settings → Shop Agent usage** (saved in `Setting` as `aiDailyLimit` / `aiLimitResetAt`, both in History).
- **Usage.** Each message records its route (rule, follow-up, ai), operation, Gemini calls, input / output / thinking / cached tokens, time and estimated cost (`AiTurn`, migration `20261205200000_ai_usage`, additive). The owner sees it under **Settings → Shop Agent usage** (today, 7 or 30 days, by route, by operation, by day). Prices default to the published gemini-3.8-flash rates and can be changed with `GEMINI_PRICE_*`.
- **Once only.** Each prepared entry has its own key (`AiDraft.clientKey`): double taps, retries and two devices confirming at once save it once.
- **Audit.** Every message (who, when, what was heard, which functions, errors) is in `AiTurn`; every prepared entry and its outcome in `AiDraft`; each confirmation is also in History ("AI assistant: Sale saved (S-0012), confirmed by tap"). Migration `20261204160000_ai_assistant` (additive).
- **Voice**: recorded on the device as 16 kHz WAV (stops when you pause, at most 60 s) and sent to our server, which sends it to Gemini. Replies are read aloud (speaker button to turn off): the browser's voice in the portal, Android's text-to-speech in the app (`@capacitor-community/text-to-speech`). The app asks for the microphone the first time.
- **Model**: `gemini-3.8-flash` by default (audio input, function calling), through the official `@google/genai` SDK. Each Gemini call has a timeout and at most 2 retries on busy / server errors; a message makes at most one Gemini call (3 operations), and each user may send 40 messages per 5 minutes.

Setup: add `GEMINI_API_KEY` in the hosting settings (Vercel → Settings → Environment Variables, Production), then redeploy. Without it the assistant says it isn't set up; everything else works as before.

## Environment variables

| Name | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | yes | PostgreSQL connection string (Vercel's Neon integration sets it; `POSTGRES_PRISMA_URL` / `POSTGRES_URL` also work) |
| `DATABASE_URL_UNPOOLED` | no | Direct connection used for migrations (set by Neon) |
| `GEMINI_API_KEY` | for the AI assistant | Google Gemini API key. Server only: never put it in the app or the repository |
| `GEMINI_MODEL` | no | Gemini model for the assistant (default `gemini-3.8-flash`) |
| `GEMINI_THINKING` | no | `low` (default), `minimal` (faster, only on models that accept it), `medium` or `high` |
| `GEMINI_TIMEOUT_MS` | no | Timeout per Gemini call, default 25000 |
| `GEMINI_PRICE_INPUT`, `GEMINI_PRICE_OUTPUT`, `GEMINI_PRICE_CACHED` | no | USD per 1M tokens for the usage page's cost estimate (defaults: published gemini-3.8-flash rates) |

## Go-live checklist

- [ ] Live database is separate from any demo/dev database
- [ ] HTTPS enabled
- [ ] Owner account created with a strong password
- [ ] Opening stock and opening balances entered and checked
- [ ] Daily backup running and one restore tested
- [ ] Repository is private
