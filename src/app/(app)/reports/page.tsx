import Link from "next/link";
import { buildReport, REPORTS, PARTY_REPORTS, PROFIT_VIEWS, parseProfitView, type Col } from "@/lib/reports";
import { parsePayShow, payRecordFrom, PAY_SHOW, RATING_TONE, type PayRating } from "@/lib/pay-record";
import { COST_FILTERS, parseCostFilter } from "@/lib/sale-profit";
import { LEDGER_KINDS, type LedgerKind } from "@/lib/ledger";
import { PAY_WAYS, parsePayWay } from "@/lib/wholesale-pay";
import { partyOpts } from "@/lib/options";
import { PageHead, LinkButton, Table, Empty, Tag } from "@/components/ui";
import { Filters } from "@/components/filters";
import { PrintButton } from "@/components/print-button";
import { ExportPdfButton } from "@/components/export-pdf-button";
import { fmtMoney, fmtQty, Decimal } from "@/lib/num";
import { todayStr, monthStart, isDateStr, fmtDate, addDays } from "@/lib/dates";
import { db } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { MatchButton } from "@/components/invoice-picker";
import { inputCls } from "@/components/ui";
import type { Period } from "@/lib/group-reports";
import { SearchSelectField } from "@/components/search-select";
import { MonthlySalesView } from "@/components/monthly-sales-view";
import { isMonthStr, parseMonths } from "@/lib/monthly-sales";


function cell(c: Col, v: unknown) {
  if (v === null || v === undefined || v === "") return "";
  if (c.kind === "money") return fmtMoney(v as Decimal);
  if (c.kind === "qty") return fmtQty(v as Decimal);
  if (c.kind === "pct") return (v as Decimal).toFixed(1) + "%";
  if (c.kind === "date") return isDateStr(v) ? fmtDate(v) : String(v);
  return String(v);
}

function ReportTabs({ tab }: { tab: string }) {
  return (
    <nav className="no-print -mx-4 mb-4 flex gap-1.5 overflow-x-auto px-4 pb-1 md:mx-0 md:flex-wrap md:px-0">
      {Object.entries(REPORTS).map(([k, label]) => (
        <Link key={k} href={`/reports?tab=${k}`} className={`shrink-0 rounded-full border px-3.5 py-2 text-[13px] font-semibold whitespace-nowrap ${k === tab ? "border-navy bg-navy text-white" : "border-line bg-white text-ink hover:bg-bg"}`}>{label}</Link>
      ))}
    </nav>
  );
}

export default async function Reports({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const tab = sp.tab && sp.tab in REPORTS ? sp.tab : "groups";
  if (tab === "salesmonthly") {
    // month selector only, no day dates
    const month = isMonthStr(sp.month) ? sp.month : todayStr().slice(0, 7);
    return (
      <>
        <PageHead title="Reports" sub="Monthly Sales & Margin Report: retail and wholesale, month by month" />
        <ReportTabs tab={tab} />
        <MonthlySalesView month={month} months={parseMonths(sp.months)} />
      </>
    );
  }
  const defFrom = tab === "monthly" ? todayStr().slice(0, 4) + "-01-01" : tab === "payrecord" ? payRecordFrom(todayStr()) : monthStart(todayStr());
  const from = isDateStr(sp.from) ? sp.from : defFrom;
  const to = isDateStr(sp.to) ? sp.to : todayStr();
  const group = Number(sp.group) || undefined;
  const item = Number(sp.item) || undefined;
  const channel = sp.channel === "RETAIL" || sp.channel === "WHOLESALE" ? sp.channel : undefined;
  const period: Period = sp.period === "day" || sp.period === "month" || sp.period === "year" ? sp.period : "total";
  const usesGroup = tab === "groups" || tab === "products" || tab === "stock" || tab === "register";
  const usesChannel = tab === "groups" || tab === "register" || tab === "profit";
  const profitTab = tab === "profit";
  const by = profitTab ? parseProfitView(sp.by) : undefined;
  const itemQ = profitTab ? sp.itemq?.trim().slice(0, 60) || undefined : undefined;
  const cost = profitTab ? parseCostFilter(sp.cost) : undefined;
  const pays = tab === "payrecord" ? parsePayShow(sp.pays) : undefined;
  const pay = tab === "wholesalepay" ? parsePayWay(sp.pay) : undefined;
  const usesSearch = PARTY_REPORTS.includes(tab);
  const q = usesSearch ? sp.q?.trim() || undefined : undefined;
  const party = tab === "ledger" || profitTab ? Number(sp.party) || undefined : undefined;
  const kind = tab === "ledger" && sp.kind && sp.kind in LEDGER_KINDS ? (sp.kind as LedgerKind) : undefined;
  const [groups, items, parties] = await Promise.all([
    usesGroup ? db.productGroup.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }) : [],
    // only the chosen group's items, never the full list
    tab === "groups" && group ? db.product.findMany({ where: { groupId: group }, select: { id: true, name: true }, orderBy: { name: "asc" } }) : [],
    tab === "ledger" || profitTab ? partyOpts("ANY", party) : [],
  ]);
  let rep: Awaited<ReturnType<typeof buildReport>>;
  let error = "";
  try {
    rep = tab === "ledger" && !party ? { title: "Party ledger", columns: [], rows: [] } : await buildReport(tab, { from, to, group, item, period, channel: usesChannel ? channel : undefined, q, party, kind, by, itemQ, cost, pays, pay });
  } catch (e) {
    error = e instanceof Error ? e.message : "Could not build the report";
    rep = { title: "", columns: [], rows: [] };
  }
  const qs = (extra: Record<string, string | number | undefined>) =>
    "/reports?" + new URLSearchParams(Object.entries({ tab, from, to, group, item, channel: usesChannel ? channel : undefined, period: period === "total" ? undefined : period, q, party, kind, by: by === "sale" ? undefined : by, itemq: itemQ, cost, pays, pay, ...extra }).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)])).toString();
  const today = todayStr();
  const exportQs = qs({}).replace("/reports?", "");
  const right = (c: Col) => c.kind === "money" || c.kind === "qty" || c.kind === "pct";
  return (
    <>
      <PageHead title="Reports" actions={<><ExportPdfButton href={`/api/pdf?doc=report&report=${tab}&${exportQs}`} /><LinkButton href={`/api/export?report=${tab}&${exportQs}`}>Excel</LinkButton><PrintButton /></>} />
      <ReportTabs tab={tab} />
      {tab === "groups" && (
        <div className="no-print -mx-4 mb-3 flex gap-3 overflow-x-auto px-4 text-[13px] font-medium whitespace-nowrap md:mx-0 md:px-0">
          <Link className="text-navy" href={qs({ from: today, to: today, period: undefined })}>Today</Link>
          <Link className="text-navy" href={qs({ from: addDays(today, -1), to: addDays(today, -1), period: undefined })}>Yesterday</Link>
          <Link className="text-navy" href={qs({ from: addDays(today, -6), to: today, period: undefined })}>Last 7 days</Link>
          <Link className="text-navy" href={qs({ from: monthStart(today), to: today, period: undefined })}>This month</Link>
          <Link className="text-navy" href={qs({ from: monthStart(today), to: today, period: "day" })}>This month by day</Link>
          <Link className="text-navy" href={qs({ from: today.slice(0, 4) + "-01-01", to: today, period: "month" })}>This year by month</Link>
        </div>
      )}
      <Filters
        from={from}
        to={to}
        hideSearch
        extra={
          <>
            <input type="hidden" name="tab" value={tab} />
            {pay && <input type="hidden" name="pay" value={pay} />}
            {usesGroup && (
              <label className="flex flex-col text-[13px] text-mute">Group
                <SearchSelectField name="group" defaultValue={group ? Number(group) : null} options={groups.map((g) => ({ id: g.id, name: g.name }))} emptyLabel="All groups" placeholder="All groups" className="mt-1 w-44" ariaLabel="Group" />
              </label>
            )}
            {tab === "groups" && group && (
              <label className="flex flex-col text-[13px] text-mute">Item
                <SearchSelectField name="item" defaultValue={item ? Number(item) : null} options={items.map((i) => ({ id: i.id, name: i.name }))} emptyLabel="All items in group" placeholder="All items" className="mt-1 w-48" ariaLabel="Item" />
              </label>
            )}
            {usesChannel && (
              <label className="flex flex-col text-[13px] text-mute">Sales
                <select name="channel" defaultValue={channel ?? ""} className={`${inputCls} mt-1 w-36!`}>
                  <option value="">Retail + wholesale</option>
                  <option value="RETAIL">Retail only</option>
                  <option value="WHOLESALE">Wholesale only</option>
                </select>
              </label>
            )}
            {tab === "ledger" && (
              <>
                <label className="flex flex-col text-[13px] text-mute">Party
                  <SearchSelectField name="party" defaultValue={party ?? null} options={parties} placeholder="Choose party" className="mt-1 w-56" ariaLabel="Party" />
                </label>
                <label className="flex flex-col text-[13px] text-mute">Type
                  <select name="kind" defaultValue={kind ?? ""} className={`${inputCls} mt-1 w-40!`}>
                    <option value="">All transactions</option>
                    <option value="SALE">Sales</option>
                    <option value="PURCHASE">Purchases</option>
                    <option value="RECEIPT">Receipts</option>
                    <option value="PAYMENT">Payments</option>
                  </select>
                </label>
              </>
            )}
            {profitTab && (
              <>
                <label className="flex flex-col text-[13px] text-mute">View
                  <select name="by" defaultValue={by} className={`${inputCls} mt-1 w-36!`}>
                    {Object.entries(PROFIT_VIEWS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                  </select>
                </label>
                <label className="flex flex-col text-[13px] text-mute">Party
                  <SearchSelectField name="party" defaultValue={party ?? null} options={parties} emptyLabel="All parties" placeholder="All parties" className="mt-1 w-52" ariaLabel="Party" />
                </label>
                <label className="flex flex-col text-[13px] text-mute">Item
                  <input name="itemq" defaultValue={itemQ} placeholder="Item name" className={`${inputCls} mt-1 w-40!`} />
                </label>
                <label className="flex flex-col text-[13px] text-mute">Cost
                  <select name="cost" defaultValue={cost ?? ""} className={`${inputCls} mt-1 w-36!`}>
                    <option value="">All sales</option>
                    {Object.entries(COST_FILTERS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                  </select>
                </label>
              </>
            )}
            {usesSearch && (
              <label className="flex flex-col text-[13px] text-mute">Search
                <input name="q" defaultValue={q} placeholder="Party name or mobile" className={`${inputCls} mt-1 w-48!`} />
              </label>
            )}
            {pays && <input type="hidden" name="pays" value={pays} />}
            {tab === "groups" && (
              <label className="flex flex-col text-[13px] text-mute">Show
                <select name="period" defaultValue={period} className={`${inputCls} mt-1 w-36!`}>
                  <option value="total">Period total</option>
                  <option value="day">Daily</option>
                  <option value="month">Monthly</option>
                  <option value="year">Yearly</option>
                </select>
              </label>
            )}
          </>
        }
      />
      {tab === "groups" && group && (
        <div className="no-print mb-2 text-sm">
          <Link className="text-navy" href={qs({ group: undefined, item: undefined })}>← All groups</Link>
          {item && <> · <Link className="text-navy" href={qs({ item: undefined })}>All items in {groups.find((g) => g.id === group)?.name}</Link></>}
        </div>
      )}
      {error && <Empty>{error}</Empty>}
      {tab === "ledger" && !party && <Empty>Choose a party above to see its combined ledger: sales, purchases, receipts and payments with a running balance.</Empty>}
      {(tab === "outstanding" || tab === "receivable" || tab === "payable") && <p className="no-print mb-2 text-[13px] text-mute">Balances as at the &quot;To&quot; date. Receivable (In) and Payable (Out) are shown separately for each party.</p>}
      {profitTab && (
        <nav className="no-print mb-3 inline-flex rounded-[10px] bg-[#eef0f3] p-1 text-[13px]" aria-label="View">
          {Object.entries(PROFIT_VIEWS).map(([k, l]) => (
            <Link key={k} href={qs({ by: k === "sale" ? undefined : k })} className={`rounded-lg px-3 py-1.5 font-medium ${by === k ? "bg-white text-ink shadow-[0_1px_2px_rgba(16,24,40,.12)]" : "text-mute hover:text-ink"}`}>{l}</Link>
          ))}
        </nav>
      )}
      {tab === "payrecord" && (
        <nav className="no-print mb-3 flex gap-1 overflow-x-auto text-[13px]" aria-label="Show">
          {([["", "All"], ...Object.entries(PAY_SHOW)] as [string, string][]).map(([k, l]) => (
            <Link key={k} href={qs({ pays: k || undefined })} scroll={false} className={`whitespace-nowrap rounded-full border px-3 py-1.5 font-medium ${(pays ?? "") === k ? "border-navy bg-tint text-navy" : "border-line bg-white text-mute hover:text-ink"}`}>{l}</Link>
          ))}
        </nav>
      )}
      {tab === "wholesalepay" && (
        <nav className="no-print mb-3 inline-flex rounded-[10px] bg-[#eef0f3] p-1 text-[13px]" aria-label="View">
          {[[undefined, "Day by day"] as const, ...(Object.keys(PAY_WAYS) as (keyof typeof PAY_WAYS)[]).map((k) => [k, `${PAY_WAYS[k]} parties`] as const)].map(([k, l]) => (
            <Link key={l} href={qs({ pay: k })} className={`rounded-lg px-3 py-1.5 font-medium ${pay === k ? "bg-white text-ink shadow-[0_1px_2px_rgba(16,24,40,.12)]" : "text-mute hover:text-ink"}`}>{l}</Link>
          ))}
        </nav>
      )}
      {rep.summary && (
        <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {rep.summary.map((x) => (
            <div key={x.label} className={`rounded-xl border p-3 ${x.tone === "warn" ? "border-amber-200 bg-amber-50" : "border-line bg-white"}`}>
              <div className="text-[12px] text-mute">{x.label}</div>
              <div className={`num text-[15px] font-semibold ${x.tone === "good" ? "text-good" : x.tone === "bad" ? "text-bad" : x.tone === "warn" ? "text-amber-800" : ""}`}>{x.pay ? <Link className="underline underline-offset-4" href={qs({ pay: x.pay })}>{x.value}</Link> : x.value}</div>
            </div>
          ))}
        </div>
      )}
      {rep.note && <div className="mb-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-800">{rep.note}</div>}
      <h2 className="mb-2 font-semibold">{rep.title}</h2>
      {error || (tab === "ledger" && !party) ? null : rep.rows.length === 0 ? <Empty>No records available for this period yet. Add sales or purchases and they will show here.</Empty> : (
        <Table
          head={<tr>{rep.columns.map((c) => <th key={c.key} className={`px-3 py-2 font-medium ${right(c) ? "text-right" : ""}`}>{c.label}</th>)}</tr>}
          foot={rep.total && <tr>{rep.columns.map((c) => <td key={c.key} className={`num ${right(c) ? "text-right" : ""}`}>{cell(c, rep.total![c.key])}</td>)}</tr>}
        >
          {rep.rows.map((r, i) => (
            <tr key={i}>{rep.columns.map((c) => <td key={c.key} className={right(c) || c.kind === "date" ? `num ${right(c) ? "text-right" : ""}` : "whitespace-nowrap"}>{tab === "payrecord" && c.key === "name" ? <Link className="font-medium text-navy" href={`/parties/${r._pid}`}>{cell(c, r[c.key])}</Link> : tab === "payrecord" && c.key === "rating" ? <Tag tone={RATING_TONE[r._rating as PayRating]}>{cell(c, r[c.key])}</Tag> : (profitTab || tab === "invoices") && c.key === "number" && Number(r._vid) > 0 ? <Link className="font-medium text-navy" href={`/sales/${r._vid}`}>{cell(c, r[c.key])}</Link> : profitTab && c.key === "status" ? <span className={r[c.key] === "Entered" ? "text-good" : "font-medium text-amber-700"}>{cell(c, r[c.key])}</span> : c.kind === "date" && (tab === "daily" || tab === "groups" || tab === "wholesalepay") ? <Link className="text-navy" href={`/sales?from=${r[c.key]}&to=${r[c.key]}${tab === "wholesalepay" ? "&channel=WHOLESALE" : ""}`}>{cell(c, r[c.key])}</Link> : tab === "groups" && c.key === "name" && r._key !== null && Number(r._key) > 0 && !item ? <Link className="font-medium text-navy" href={group ? qs({ item: Number(r._key), period: period === "total" ? (addDays(from, 31) >= to ? "day" : "month") : period }) : qs({ group: Number(r._key) })}>{cell(c, r[c.key])}</Link> : tab === "wholesalepay" && c.key === "name" && Number(r._pid) > 0 ? <Link className="font-medium text-navy" href={`/parties/${r._pid}`}>{cell(c, r[c.key])}</Link> : cell(c, r[c.key])}</td>)}</tr>
          ))}
        </Table>
      )}
      {tab === "invoices" && (
        <div className="mt-3 space-y-3 text-sm text-mute">
          <p>Invoices of parties dated in this period, with every receipt settled against them (whenever it came) and what is still due.</p>
          {(await getUser())?.role === "OWNER" && (
            <div className="flex flex-wrap items-start gap-2">
              <LinkButton href="/receipts/close">Close old invoices as received</LinkButton>
              <MatchButton label="Match old receipts of all parties, oldest invoice first" />
            </div>
          )}
        </div>
      )}
      {tab === "payrecord" && (
        <p className="mt-2 text-sm text-mute">
          Days are counted from the bill date to the receipt date. A good payer has paid at least 4 of 5 bills on time and has nothing overdue. Unpaid bills count as late only after the on-time days are over. Receipts with no invoice chosen are taken against the oldest bill first. A party needs 2 finished bills before it is judged.
          {(await getUser())?.role === "OWNER" && <> The days can be changed in <Link className="text-navy underline" href="/settings">Settings</Link>.</>}
        </p>
      )}
      {profitTab && <p className="mt-2 text-sm text-mute">Cost and profit come from the cost price or margin typed when the sale was recorded. Sales without one are Cost pending: they count in sales but not in cost, profit or margin %. Edit a sale to add its cost.</p>}
      {tab === "wholesalepay" && <p className="mt-2 text-sm text-mute">Cash and bank are what was paid with the sale. The rest of the bill is credit, even if the customer has paid since: that money is under Receipts by party.</p>}
      {tab === "products" && <p className="mt-2 text-sm text-mute">This report uses the weighted average purchase cost from stock. For profit from the cost typed at each sale, see <Link className="text-navy underline" href="/reports?tab=profit">Sales profit</Link>.</p>}
      {tab === "stock" && <p className="mt-2 text-sm text-mute">Stock is valued at weighted average purchase cost, as at the &quot;To&quot; date.</p>}
    </>
  );
}
