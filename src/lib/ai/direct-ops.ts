import "server-only";
// More predefined read-only questions Shop Agent answers directly from the database (direct.ts picks
// them). They work like the read operations in ops.ts: fixed queries in data.ts, a reply written from
// the figures. They are kept apart from OPS because Gemini is not offered them (its instruction stays
// as it was tested); the AI Learning Centre can't point phrases at them either.
import * as data from "./data";
import { ToolError } from "./data";
import { OPS, cap, dmy, inr, item, named, party, periodOf, qty, s, e, say, str, tabled, wholeInr, period, type Op, type OpCtx, type OpResult, type Period } from "./ops";
import { STANDARD } from "./catalog";
import { resultTable, runSpec, tableText } from "./query-engine";
import { note } from "./turn-context";

const none = (ctx: OpCtx, what: { en: string; hi: string }, pr: Period): OpResult => ({ reply: say(ctx.lang, `${what.en} ${pr.en}: none.`, `${cap(pr.hi)} ${what.hi}: kuch nahi.`) });
const incomplete = (ctx: OpCtx, pending: number | null) => (pending ? say(ctx.lang, ` Incomplete: ${inr(pending)} of sales have no cost entered.`, ` Adhoora: ${inr(pending)} ki sale ka cost nahi dala.`) : "");
const TYPES = { SALE: { en: "sales", hi: "sales" }, PURCHASE: { en: "purchases", hi: "purchases" }, RECEIPT: { en: "receipts", hi: "receipts" }, PAYMENT: { en: "payments", hi: "payments" }, EXPENSE: { en: "expenses", hi: "kharche" } };

export const DIRECT_OPS: Record<string, Op> = {
  sales_split: {
    kind: "read",
    description: "Retail and wholesale sales of a period.",
    params: { ...period, channel: e(["retail", "wholesale"]) },
    async run(ctx, p) {
      const pr = periodOf(p);
      const r = await data.salesReport(pr);
      if (p.channel) note({ channel: p.channel });
      if (p.channel === "retail" || p.channel === "wholesale") return { reply: say(ctx.lang, `${cap(p.channel)} sales ${pr.en}: ${inr(r[p.channel])} (all sales ${inr(r.totalSales)}).`, `${cap(pr.hi)} ki ${p.channel} sale ${inr(r[p.channel])} (kul sale ${inr(r.totalSales)}).`) };
      return tabled(say(ctx.lang, `Sales ${pr.en}: ${inr(r.totalSales)}.`, `${cap(pr.hi)} ki sale ${inr(r.totalSales)}.`), [[say(ctx.lang, "Type", "Type")], [say(ctx.lang, "Sales", "Sale"), true]], [
        ["Retail", inr(r.retail)],
        ["Wholesale", inr(r.wholesale)],
        ...(r.freightBilled ? [["Freight", inr(r.freightBilled)]] : []),
      ]);
    },
  },
  expenses_on: {
    kind: "read",
    description: "Expenses on one head, with a word in the note, or paid in cash / bank only.",
    params: { ...period, category: s("Expense head"), note: s("Word in the note"), mode: e(["cash", "bank"]) },
    async run(ctx, p) {
      const pr = periodOf(p);
      const cat = str(p.category) || p.category_id ? await named("expenseCategory", p, "category", { en: "expense head", hi: "kharche ka head" }, ctx.lang) : null;
      const word = str(p.note);
      const mode = p.mode === "cash" || p.mode === "bank" ? p.mode : undefined;
      if (cat) note({ category: cat.name });
      if (word) note({ note: word });
      if (mode) note({ mode });
      const r = await data.expensesOn({ ...pr, categoryId: cat?.id, note: word || undefined, mode });
      const on = [cat?.name ?? (word ? `"${word}"` : ""), mode === "cash" ? "cash" : mode ? "bank/UPI" : ""].filter(Boolean).join(", ");
      const head = say(ctx.lang, `Expenses${on ? ` (${on})` : ""} ${pr.en}: ${inr(r.total ?? 0)} (${r.entries} entries).`, `${cap(pr.hi)} kharcha${on ? ` (${on})` : ""}: ${inr(r.total ?? 0)} (${r.entries} entries).`);
      return r.latest.length ? tabled(head, [["Date"], [say(ctx.lang, "For", "Kis par")], ["Amount", true]], r.latest.map((v) => [dmy(v.date), v.what, inr(v.amount)]), r.entries) : { reply: head };
    },
  },
  money_flow: {
    kind: "read",
    description: "Money that came in and went out, cash and bank / UPI apart.",
    params: { ...period, way: e(["in", "out", "both"]), mode: e(["cash", "bank"]) },
    async run(ctx, p) {
      const pr = periodOf(p);
      const f = await data.moneyFlow(pr);
      const L = ctx.lang;
      note({ way: p.way ?? "both", ...(p.mode ? { mode: p.mode } : {}) });
      const rows: string[][] = [];
      if (p.mode !== "bank") rows.push(["Cash", inr(f.cashIn), inr(f.cashOut)]);
      if (p.mode !== "cash") rows.push(["Bank/UPI", inr(f.bankIn), inr(f.bankOut)]);
      const inn = (p.mode === "bank" ? 0 : f.cashIn!) + (p.mode === "cash" ? 0 : f.bankIn!);
      const out = (p.mode === "bank" ? 0 : f.cashOut!) + (p.mode === "cash" ? 0 : f.bankOut!);
      const m = p.mode === "cash" ? "Cash " : p.mode === "bank" ? "Bank/UPI " : "";
      const parts = [p.way !== "out" ? say(L, `came in ${inr(inn)}`, `aaya ${inr(inn)}`) : "", p.way !== "in" ? say(L, `went out ${inr(out)}`, `gaya ${inr(out)}`) : ""].filter(Boolean).join(", ");
      const head = say(L, `${m || "Money "}${pr.en}: ${parts}.`, `${cap(pr.hi)} ${m || "paisa "}${parts}.`);
      return rows.length > 1 ? tabled(head, [["Account"], [say(L, "In", "Aaya"), true], [say(L, "Out", "Gaya"), true]], rows) : { reply: head };
    },
  },
  last_entries: {
    kind: "read",
    description: "The latest sales, purchases, receipts, payments or expenses, for the shop or one party.",
    params: { type: e(Object.keys(TYPES)), party: s("Party name (optional)"), limit: { type: "number" } },
    async run(ctx, p) {
      const type = (str(p.type) in TYPES ? str(p.type) : "SALE") as keyof typeof TYPES;
      const who = await party(p, "party", ctx.lang, false);
      const limit = Math.min(50, Math.max(1, Number(p.limit) || 5));
      note({ type, limit });
      const rows = await data.lastEntries({ type, partyId: who?.id, limit });
      const w = TYPES[type];
      if (!rows.length) return { reply: say(ctx.lang, `No ${w.en}${who ? ` for ${who.name}` : ""} yet.`, `${who ? who.name + " ke " : ""}${cap(w.hi)} abhi koi nahi hain.`) };
      const last = rows[0];
      const head = say(ctx.lang, `Last ${w.en}${who ? ` of ${who.name}` : ""}: ${inr(last.amount)} on ${dmy(last.date)}${who ? "" : ` (${last.who})`}.`, `${who ? who.name + " ke " : ""}aakhri ${w.hi}: ${inr(last.amount)}, ${dmy(last.date)} ko${who ? "" : ` (${last.who})`}.`);
      return tabled(cap(head), who ? [["No."], ["Date"], ["Amount", true]] : [["No."], ["Date"], [type === "EXPENSE" ? "Head" : "Party"], ["Amount", true]], rows.map((r) => (who ? [r.number, dmy(r.date), inr(r.amount)] : [r.number, dmy(r.date), r.who, inr(r.amount)])));
    },
  },
  compare: {
    kind: "read",
    description: "Sales, purchases, expenses or gross profit of two periods side by side.",
    params: { ...period, vs: { type: "object" }, what: e(["sales", "purchases", "expenses", "profit"]) },
    async run(ctx, p) {
      const what = ["purchases", "expenses", "profit"].includes(str(p.what)) ? str(p.what) : "sales";
      const b = periodOf((p.vs ?? { period: "yesterday" }) as Record<string, unknown>);
      const a = periodOf(p);
      note({ what, vs: { from: b.from, to: b.to } });
      const [x, y] = (await Promise.all([data.totalOf(what, a), data.totalOf(what, b)])).map((v) => v ?? 0);
      const diff = Math.round((x - y) * 100) / 100;
      const pct = y > 0 ? ` (${Math.abs(Math.round((diff / y) * 1000) / 10)}%)` : "";
      const w = { sales: say(ctx.lang, "Sales", "Sale"), purchases: "Purchase", expenses: say(ctx.lang, "Expenses", "Kharcha"), profit: "Gross profit" }[what]!;
      const more = diff === 0 ? say(ctx.lang, "the same", "barabar") : diff > 0 ? say(ctx.lang, `${inr(diff)}${pct} more`, `${inr(diff)}${pct} zyada`) : say(ctx.lang, `${inr(-diff)}${pct} less`, `${inr(-diff)}${pct} kam`);
      return tabled(say(ctx.lang, `${w} ${a.en} ${inr(x)}, ${b.en} ${inr(y)}: ${more}.`, `${w} ${a.hi} ${inr(x)}, ${b.hi} ${inr(y)}: ${more}.`), [[say(ctx.lang, "Period", "Samay")], [w, true]], [
        [cap(say(ctx.lang, a.en, a.hi)), inr(x)],
        [cap(say(ctx.lang, b.en, b.hi)), inr(y)],
      ]);
    },
  },
  party_items: {
    kind: "read",
    description: "Item by item, what one party bought in a period.",
    params: { ...period, party: s("Party name") },
    async run(ctx, p) {
      const who = (await party(p, "party", ctx.lang, true))!;
      const pr = periodOf(p);
      const r = await data.partyItems({ ...pr, partyId: who.id });
      if (!r.rows.length) return none(ctx, { en: `Sales to ${who.name}`, hi: `${who.name} ko sale` }, pr);
      return tabled(say(ctx.lang, `${who.name} bought ${inr(r.total)} ${pr.en}:`, `${who.name} ne ${pr.hi} ${inr(r.total)} ka maal liya:`), [["Item"], ["Qty", true], [say(ctx.lang, "Sales", "Sale"), true]], r.rows.map((x) => [x.name, x.qty ? qty(x.qty, x.unit) : "—", inr(x.sales)]));
    },
  },
  party_item: {
    kind: "read",
    description: "One item sold to one party in a period: quantity, value and the rate each time.",
    params: { ...period, party: s("Party name"), item: s("Item name") },
    async run(ctx, p) {
      const who = (await party(p, "party", ctx.lang, true))!;
      const it = await item(str(p.item), p.item_id, "item", ctx.lang);
      const pr = periodOf(p);
      const r = await data.partyItem({ ...pr, partyId: who.id, item: it.name });
      if (!r.lines.length) return none(ctx, { en: `${it.name} sold to ${who.name}`, hi: `${who.name} ko ${it.name}` }, pr);
      const last = r.lines[0];
      const rate = last.rate != null ? say(ctx.lang, ` Last rate ${inr(last.rate)} on ${dmy(last.date)}.`, ` Pichhla rate ${inr(last.rate)}, ${dmy(last.date)} ko.`) : "";
      return tabled(say(ctx.lang, `${it.name} to ${who.name} ${pr.en}: ${r.qty ? qty(r.qty, r.unit) + ", " : ""}${inr(r.sales)}.${rate}`, `${who.name} ko ${pr.hi} ${it.name}: ${r.qty ? qty(r.qty, r.unit) + ", " : ""}${inr(r.sales)}.${rate}`), [["No."], ["Date"], ["Qty", true], ["Rate", true], ["Amount", true]], r.lines.map((l) => [l.number, dmy(l.date), l.qty != null ? qty(l.qty) : "—", l.rate != null ? inr(l.rate) : "—", inr(l.amount)]));
    },
  },
  item_buyers: {
    kind: "read",
    description: "Who bought one item in a period.",
    params: { ...period, item: s("Item name") },
    async run(ctx, p) {
      const it = await item(str(p.item), p.item_id, "item", ctx.lang);
      const pr = periodOf(p);
      const r = await data.itemBuyers({ ...pr, item: it.name });
      if (!r.rows.length) return none(ctx, { en: `Sales of ${it.name}`, hi: `${it.name} ki sale` }, pr);
      return tabled(say(ctx.lang, `Who bought ${it.name} ${pr.en} (${inr(r.total)}):`, `${it.name} ${pr.hi} kisne liya (${inr(r.total)}):`), [["Customer"], [say(ctx.lang, "Sales", "Sale"), true]], r.rows.map((x) => [x.name, inr(x.sales)]));
    },
  },
  figures_for: {
    kind: "read",
    description: "Sales, gross profit and margin of one party, item or group in a period.",
    params: { ...period, party: s("Party name"), item: s("Item name"), group: s("Group name") },
    async run(ctx, p) {
      const who = str(p.party) || p.party_id ? await party(p, "party", ctx.lang, true) : null;
      const it = !who && (str(p.item) || p.item_id) ? await item(str(p.item), p.item_id, "item", ctx.lang) : null;
      const g = !who && !it ? await named("productGroup", p, "group", { en: "group", hi: "group" }, ctx.lang) : null;
      if (g) note({ group: g.name });
      const pr = periodOf(p);
      const r = await data.figuresFor({ ...pr, partyId: who?.id, item: it?.name, groupId: g?.id });
      const name = (who ?? it ?? g)!.name;
      if (!r.entries) return none(ctx, { en: `Sales of ${name}`, hi: `${name} ki sale` }, pr);
      const profit = r.costedSales ? say(ctx.lang, `Gross profit ${inr(r.profit)}${r.marginPct != null ? ` (margin ${r.marginPct}%)` : ""}.`, `Gross profit ${inr(r.profit)}${r.marginPct != null ? ` (margin ${r.marginPct}%)` : ""}.`) : say(ctx.lang, "Profit not known: no cost entered on these sales.", "Profit pata nahi: in sales ka cost nahi dala.");
      return { reply: say(ctx.lang, `${name} ${pr.en}: sales ${inr(r.sales)} (${r.entries} entries). ${profit}`, `${name} ${pr.hi}: sale ${inr(r.sales)} (${r.entries} entries). ${profit}`) + (r.costedSales ? incomplete(ctx, r.pendingSales) : "") };
    },
  },
  bill_count: {
    kind: "read",
    description: "How many sale bills and customers in a period.",
    params: period,
    async run(ctx, p) {
      const pr = periodOf(p);
      const r = await data.billCount(pr);
      return { reply: say(ctx.lang, `Bills ${pr.en}: ${r.bills}. Named customers: ${r.customers}, bills without a customer name: ${r.walkIn}.`, `${cap(pr.hi)} ${r.bills} bill bane. Naam wale customer ${r.customers}, bina naam ke bill ${r.walkIn}.`) };
    },
  },
  sales_days: {
    kind: "read",
    description: "The best or worst sales day of a period, or the average per day.",
    params: { ...period, what: e(["best", "worst", "average"]) },
    async run(ctx, p) {
      const pr = p.period || p.from || p.to ? periodOf(p) : periodOf({ period: "this_month" });
      note({ what: p.what ?? "best" });
      const r = await data.salesDays(pr);
      if (!r.days.length) return none(ctx, { en: "Sales", hi: "sale" }, pr);
      if (p.what === "average") return { reply: say(ctx.lang, `Average sales per day ${pr.en}: ${inr(r.average)} (${inr(r.total)} over ${r.days.length} days with sales).`, `${cap(pr.hi)} roz ki average sale ${inr(r.average)} (${r.days.length} din mein ${inr(r.total)}).`) };
      const sorted = [...r.days].sort((a, b) => (p.what === "worst" ? a.sales - b.sales : b.sales - a.sales));
      const top = sorted[0];
      return tabled(p.what === "worst" ? say(ctx.lang, `Lowest sales day ${pr.en}: ${dmy(top.date)}, ${inr(top.sales)}.`, `${cap(pr.hi)} sabse kam sale ${dmy(top.date)} ko: ${inr(top.sales)}.`) : say(ctx.lang, `Best sales day ${pr.en}: ${dmy(top.date)}, ${inr(top.sales)}.`, `${cap(pr.hi)} sabse zyada sale ${dmy(top.date)} ko: ${inr(top.sales)}.`), [["Date"], [say(ctx.lang, "Sales", "Sale"), true]], sorted.map((d) => [dmy(d.date), inr(d.sales)]), sorted.length, 5);
    },
  },
  net_profit: {
    kind: "read",
    description: "Gross profit less expenses of a period.",
    params: period,
    async run(ctx, p) {
      const pr = periodOf(p);
      const r = await data.netProfit(pr);
      const loss = (r.net ?? 0) < 0;
      return { reply: say(ctx.lang, `Net ${loss ? "loss" : "profit"} ${pr.en}: ${inr(Math.abs(r.net ?? 0))} (gross profit ${inr(r.gross)} less expenses ${inr(r.expenses)}).`, `${cap(pr.hi)} net ${loss ? "nuksan" : "profit"} ${inr(Math.abs(r.net ?? 0))} (gross profit ${inr(r.gross)}, kharcha ${inr(r.expenses)}).`) + incomplete(ctx, r.complete ? 0 : r.pendingSales) };
    },
  },
  dues_both: {
    kind: "read",
    description: "What the shop has to receive and to pay in all.",
    async run(ctx) {
      const r = await data.duesBoth();
      return tabled(say(ctx.lang, `To receive ${inr(r.receive)}, to pay ${inr(r.pay)}: net ${inr(r.net)}.`, `Lena ${inr(r.receive)}, dena ${inr(r.pay)}: net ${inr(r.net)}.`), [[""], ["Amount", true]], [
        [say(ctx.lang, "Receivable (In)", "Lena (In)"), inr(r.receive)],
        [say(ctx.lang, "Payable (Out)", "Dena (Out)"), inr(r.pay)],
      ]);
    },
  },
  returns: {
    kind: "read",
    description: "Goods returned by customers and to suppliers in a period.",
    params: period,
    async run(ctx, p) {
      const pr = periodOf(p);
      const r = await data.returnsOf(pr);
      return { reply: say(ctx.lang, `Returns ${pr.en}: sales returns ${inr(r.sale.total)} (${r.sale.entries}), purchase returns ${inr(r.purchase.total)} (${r.purchase.entries}).`, `${cap(pr.hi)} returns: sale return ${inr(r.sale.total)} (${r.sale.entries}), purchase return ${inr(r.purchase.total)} (${r.purchase.entries}).`) };
    },
  },
  party_statement: {
    kind: "read",
    description: "One party's account, entry by entry.",
    params: { ...period, party: s("Party name") },
    async run(ctx, p) {
      const who = (await party(p, "party", ctx.lang, true))!;
      const pr = p.period || p.from || p.to ? periodOf(p) : null;
      const r = await data.partyBalance({ partyId: who.id, ...(pr ? { from: pr.from, to: pr.to } : {}) });
      const net = r.net ?? 0;
      const bal = net > 0 ? `Receivable (In) ${inr(net)}` : net < 0 ? `Payable (Out) ${inr(-net)}` : say(ctx.lang, "settled", "hisaab barabar");
      const lines = r.statement.lines.filter((l) => !l.cancelled).reverse();
      const head = say(ctx.lang, `${who.name}${pr ? " " + pr.en : ""}: balance now ${bal}.`, `${who.name}${pr ? " " + pr.hi : ""}: abhi balance ${bal}.`);
      if (!lines.length) return { reply: head + say(ctx.lang, " No entries in this period.", " Is samay mein koi entry nahi.") };
      return tabled(head, [["Date"], ["Entry"], ["Out", true], ["In", true], ["Balance", true]], lines.map((l) => [dmy(l.date), [l.ref, l.text].filter(Boolean).join(" ").slice(0, 60), l.debit ? wholeInr(l.debit) : "—", l.credit ? wholeInr(l.credit) : "—", wholeInr(l.balance)]), Math.max(r.statement.entries, lines.length));
    },
  },
  standard_report: {
    kind: "read",
    description: "One of the shop's standard lists (catalog.ts).",
    params: { ...period, key: e(Object.keys(STANDARD)), limit: { type: "number" } },
    async run(ctx, p) {
      const q = STANDARD[str(p.key)];
      if (!q) throw new ToolError("That report does not exist.");
      note({ report: q.title });
      const asked = p.period || p.from || p.to ? periodOf(p) : null;
      const r = await runSpec(asked && q.spec.period ? { ...q.spec, period: "{period}" } : q.spec, asked ? { range: { from: asked.from, to: asked.to, label: say(ctx.lang, asked.en, asked.hi) } } : {});
      if (r.period) note({ from: r.period.from, to: r.period.to });
      const t = resultTable(q.title, r, q.spec.sort ?? [], Math.min(50, Math.max(1, Number(p.limit) || 10)));
      if (!t.rows.length) return { reply: `${q.title}${r.period ? `, ${r.period.label}` : ""}: ${say(ctx.lang, "nothing found.", "kuch nahi mila.")}` };
      return { reply: tableText(t), table: t };
    },
  },
};

/** An operation by name: the approved ones (ops.ts) and the direct ones. */
export const opOf = (name: string): Op | undefined => (Object.hasOwn(OPS, name) ? OPS[name] : Object.hasOwn(DIRECT_OPS, name) ? DIRECT_OPS[name] : undefined);
