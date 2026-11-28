// Reads the shop's WhatsApp chat exports (Purchase, Sales, Receipts & Payments) into records.
// Pure functions, no database. Anything that can't be read with confidence is returned as a
// "flag" with the original message, never guessed.

import { createHash } from "crypto";

export type Msg = { at: string; date: string; author: string; text: string };
export type Flag = { chat: string; at: string; reason: string; text: string };

export type PurchaseRec = { key: string; at: string; date: string; item: string; qty: number; unit: "pcs" | "dzn"; amount: number; detail: string };
export type SalesRec = { key: string; at: string; date: string; channel: "RETAIL" | "WHOLESALE"; sales: number; profit: number; note: string };
export type MoneyRec = { key: string; at: string; date: string; type: "RECEIPT" | "PAYMENT"; party: string; amount: number; note: string };
export type Parsed = { purchases: PurchaseRec[]; sales: SalesRec[]; money: MoneyRec[]; flags: Flag[]; info: string[]; chats: string[] };

const LINE = /^(\d{1,2})\/(\d{1,2})\/(\d{4}), (\d{1,2}):(\d{2})\s?([ap]\.?m\.?)? - ([^:]+?): ([\s\S]*)$/i;
const SYSTEM = /^(\d{1,2})\/(\d{1,2})\/(\d{4}), \d{1,2}:\d{2}\s?([ap]\.?m\.?)? - /i;

const pad = (n: number | string) => String(n).padStart(2, "0");

/** Splits an exported chat into messages (multi-line messages kept together). System lines are dropped. */
export function splitMessages(raw: string): Msg[] {
  const out: Msg[] = [];
  let cur: Msg | null = null;
  for (const line of raw.replace(/\r/g, "").replace(/‎| /g, " ").split("\n")) {
    const m = LINE.exec(line);
    if (m) {
      if (cur) out.push(cur);
      const [, d, mo, y, h, mi, ap, author, text] = m;
      let hh = Number(h) % 12;
      if (ap && /p/i.test(ap)) hh += 12;
      if (!ap) hh = Number(h);
      cur = { date: `${y}-${pad(mo)}-${pad(d)}`, at: `${y}-${pad(mo)}-${pad(d)} ${pad(hh)}:${mi}`, author: author.trim(), text };
    } else if (SYSTEM.test(line)) {
      if (cur) out.push(cur);
      cur = null;
    } else if (cur) cur.text += "\n" + line;
  }
  if (cur) out.push(cur);
  return out
    .map((m) => ({ ...m, text: m.text.replace(/<This message was edited>/gi, "").trim() }))
    .filter((m) => m.text && !/^<Media omitted>$|^This message was deleted$|^null$/i.test(m.text));
}

/** "22.9.26", "8-11-26", "06.10.2026" -> 2026-09-22. Null when it isn't a single clear date. */
export function parseDate(s: string, messageDate: string): string | null {
  const t = s.trim().replace(/\s+/g, "");
  if (/to/i.test(t)) return null;
  const m = /^(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{2}|\d{4})$/.exec(t);
  if (!m) return null;
  const d = Number(m[1]), mo = Number(m[2]);
  const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const iso = `${y}-${pad(mo)}-${pad(d)}`;
  const dt = new Date(iso + "T00:00:00Z");
  if (dt.getUTCDate() !== d) return null;
  // a record can't be dated after the day it was sent, or more than ~4 months before
  const sent = new Date(messageDate + "T00:00:00Z").getTime();
  if (dt.getTime() > sent + 86400000 || dt.getTime() < sent - 130 * 86400000) return null;
  return iso;
}

/** "1,78,085/-", "48'870/-", "6021", "nil", "" -> number or null (nil/blank is 0 when allowBlank). */
export function parseAmount(s: string | undefined, allowBlank = false): number | null {
  if (s === undefined) return allowBlank ? 0 : null;
  const t = s.replace(/\/-|₹|rs\.?|\s/gi, "").replace(/[,']/g, "");
  if (t === "" || /^nil$/i.test(t)) return allowBlank ? 0 : null;
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  return Number(t);
}

const key = (chat: string, m: Msg, extra = "") => "wa:" + createHash("sha256").update(`${chat}|${m.at}|${m.text}|${extra}`).digest("hex").slice(0, 40);
const field = (text: string, name: string) => new RegExp(`^\\s*${name}\\s*[:\\-]*\\s*:?-?\\s*(.*)$`, "im").exec(text)?.[1]?.trim();

export function detectChat(name: string, msgs: Msg[]): "PURCHASE" | "SALES" | "MONEY" | null {
  const n = name.toLowerCase();
  if (/purchase/.test(n)) return "PURCHASE";
  if (/receipt|payment/.test(n)) return "MONEY";
  if (/sale/.test(n)) return "SALES";
  const body = msgs.map((m) => m.text).join("\n");
  if (/^\s*Item\s*:/im.test(body) && /^\s*Total/im.test(body)) return "PURCHASE";
  if (/\*?Retail\*?/i.test(body) && /Margin/i.test(body)) return "SALES";
  if (/^\s*(\*?Receipt|\*?Payment)/im.test(body)) return "MONEY";
  return null;
}

function parsePurchases(msgs: Msg[], chat: string, out: Parsed) {
  for (const m of msgs) {
    if (!/Item/i.test(m.text) || !/Total/i.test(m.text)) continue;
    const flag = (reason: string) => out.flags.push({ chat, at: m.at, reason, text: m.text });
    const dateS = field(m.text, "Date") ?? "";
    const date = parseDate(dateS, m.date);
    const item = (field(m.text, "Item") ?? "").replace(/^[:\-\s]+/, "").trim();
    const qtyS = field(m.text, "Qty") ?? "";
    const totalS = field(m.text, "Total") ?? "";
    const qm = /^([\d.,]+)\s*(pcs|pc|nos|dzn|doz)?/i.exec(qtyS.replace(/^[:\-\s]+/, ""));
    const qty = qm ? Number(qm[1].replace(/,/g, "")) : null;
    const amount = parseAmount(totalS.replace(/^[:\-\s]+/, ""));
    if (!date) flag(`Date "${dateS}" is not one clear date`);
    else if (!item) flag("No item name");
    else if (!qty || qty <= 0) flag(`No quantity ("${qtyS}"), so stock can't be added`);
    else if (amount === null || amount <= 0) flag(`Total "${totalS}" is not a clear amount`);
    else {
      const price = field(m.text, "Price");
      const lines = m.text.split("\n").slice(1).filter((l) => !/^\s*(Date|Item|Qty|Price|Total)\b/i.test(l)).join(" ").trim();
      out.purchases.push({ key: key(chat, m), at: m.at, date, item, qty, unit: qm && /dzn|doz/i.test(qm[2] ?? "") ? "dzn" : "pcs", amount, detail: [price && `Price ${price}`, lines].filter(Boolean).join(" · ").slice(0, 200) });
    }
  }
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function parseSales(msgs: Msg[], chat: string, out: Parsed) {
  const byDate = new Map<string, SalesRec[]>();
  const monthly: { month: string; label: string; rs: number | null; rp: number | null; ws: number | null; wp: number | null }[] = [];
  for (const m of msgs) {
    const t = m.text;
    if (/^\s*LEAVE/i.test(t)) {
      out.info.push(`Leave noted: ${t.replace(/\s+/g, " ").replace(/^LEAVE:?\s*/i, "")}`);
      continue;
    }
    if (/AS PER/i.test(t) && !/Date\s*-/i.test(t)) {
      const mm = /AS PER\s+([A-Z]+)\s+(\d{4})/i.exec(t);
      const mon = mm ? MONTHS.indexOf(mm[1].slice(0, 3).toLowerCase()) + 1 : 0;
      const [r, w = ""] = t.split(/wholesale/i);
      const g = (part: string, label: string) => parseAmount(new RegExp(`${label}\\s*:?-?\\s*([^\\n]*)`, "i").exec(part)?.[1], true);
      if (mon > 0) monthly.push({ month: `${mm![2]}-${pad(mon)}`, label: t.split("\n")[0].trim(), rs: g(r, "Sales"), rp: g(r, "Margin"), ws: g(w, "Sales"), wp: g(w, "Margin") });
      else out.info.push(`Monthly total message (${t.split("\n")[0].trim()}) not imported; the daily messages are used instead.`);
      continue;
    }
    if (!/Retail/i.test(t) || !/Sales/i.test(t)) continue;
    const flag = (reason: string) => out.flags.push({ chat, at: m.at, reason, text: t });
    const dateS = /Date\s*[-:]+\s*(.+)/i.exec(t)?.[1]?.trim() ?? "";
    const date = parseDate(dateS, m.date);
    if (!date) {
      flag(`Date "${dateS}" is not one clear date`);
      continue;
    }
    const [retailPart, rest = ""] = t.split(/\*?\s*wholesale\b\*?/i);
    const wholesalePart = rest.split(/Total\s*sales/i)[0];
    const num = (part: string, label: string) => {
      const mm = new RegExp(`${label}\\s*[:\\-]*\\s*([^\\n]*)`, "i").exec(part);
      return parseAmount(mm?.[1], true);
    };
    const rs = num(retailPart, "Sales"), rp = num(retailPart, "Margin"), ws = num(wholesalePart, "Sales"), wp = num(wholesalePart, "Margin");
    if (rs === null || rp === null || ws === null || wp === null) {
      flag("Sales or margin figure is not a clear amount");
      continue;
    }
    const totalS = /Total\s*sales\s*:?-?\s*([^\n]*)/i.exec(t)?.[1];
    const total = totalS !== undefined ? parseAmount(totalS, true) : null;
    const extra = /Wholesale as per ([^\n]+)/i.exec(t)?.[1];
    const recs: SalesRec[] = [];
    if (rs > 0) recs.push({ key: key(chat, m, "R"), at: m.at, date, channel: "RETAIL", sales: rs, profit: rp, note: "" });
    if (ws > 0) recs.push({ key: key(chat, m, "W"), at: m.at, date, channel: "WHOLESALE", sales: ws, profit: wp, note: extra ? `Wholesale for ${extra.trim()}` : "" });
    if (total !== null && total !== 0 && total !== rs + ws) out.info.push(`${date}: message total ${total} differs from retail ${rs} + wholesale ${ws}; the retail and wholesale figures are used.`);
    if (byDate.has(date)) out.info.push(`${date}: sales were sent twice; the later message (${m.at}) is used.`);
    byDate.set(date, recs);
  }
  for (const recs of byDate.values()) out.sales.push(...recs);
  // The monthly summary message isn't imported (it would double the daily figures); it is used as a check.
  const fmt = (n: number) => n.toLocaleString("en-IN");
  for (const mo of monthly) {
    const inMonth = out.sales.filter((x) => x.date.startsWith(mo.month));
    const sum = (ch: string, k: "sales" | "profit") => inMonth.filter((x) => x.channel === ch).reduce((a, x) => a + x[k], 0);
    const checks: [string, number | null, number][] = [
      ["retail sales", mo.rs, sum("RETAIL", "sales")],
      ["retail margin", mo.rp, sum("RETAIL", "profit")],
      ["wholesale sales", mo.ws, sum("WHOLESALE", "sales")],
      ["wholesale margin", mo.wp, sum("WHOLESALE", "profit")],
    ];
    const diffs = checks.filter(([, a, b]) => a !== null && a !== b).map(([l, a, b]) => `${l}: summary ${fmt(a!)}, daily messages add up to ${fmt(b)}`);
    out.info.push(`${mo.label}: summary message not imported (it would count the month twice). ` + (diffs.length ? `It differs from the daily messages: ${diffs.join("; ")}.` : "It matches the daily messages."));
  }
}

function parseMoney(msgs: Msg[], chat: string, out: Parsed) {
  for (const m of msgs) {
    const t = m.text;
    const kind = /^\s*(?:Date[^\n]*\n\s*)?\*?\s*(Receipt|Payment)\b/i.exec(t)?.[1];
    if (!kind) continue;
    const flag = (reason: string) => out.flags.push({ chat, at: m.at, reason, text: t });
    const dateS = /Date\s*:?-?\s*([^\n]+)/i.exec(t)?.[1];
    const date = dateS ? parseDate(dateS, m.date) : m.date;
    const party = (/^\s*(?:To|From)\s*:?-?\s*(.+)$/im.exec(t)?.[1] ?? "").trim();
    const amount = parseAmount(/Amount\s*:?-?\s*([^\n]+)/i.exec(t)?.[1]);
    const comment = (/Comment\s*:?-?\s*([\s\S]*)$/i.exec(t)?.[1] ?? "").replace(/\s+/g, " ").trim();
    if (!date) flag(`Date "${dateS?.trim()}" is not one clear date`);
    else if (!party || /^all$/i.test(party)) flag(`No single ${kind === "Receipt" ? "customer" : "supplier"} named ("${party || "blank"}")`);
    else if (amount === null || amount <= 0) flag("Amount is not clear");
    else out.money.push({ key: key(chat, m), at: m.at, date, type: /receipt/i.test(kind) ? "RECEIPT" : "PAYMENT", party, amount, note: /^nil$/i.test(comment) ? "" : comment.slice(0, 200) });
  }
}

export function parseChats(files: { name: string; text: string }[]): Parsed {
  const out: Parsed = { purchases: [], sales: [], money: [], flags: [], info: [], chats: [] };
  for (const f of files) {
    const msgs = splitMessages(f.text);
    const kind = detectChat(f.name, msgs);
    if (!kind) {
      out.info.push(`"${f.name}" doesn't look like the Purchase, Sales or Receipts & Payments chat; skipped.`);
      continue;
    }
    out.chats.push(`${f.name} (${msgs.length} messages)`);
    if (kind === "PURCHASE") parsePurchases(msgs, "Purchase", out);
    else if (kind === "SALES") parseSales(msgs, "Sales", out);
    else parseMoney(msgs, "Receipts & Payments", out);
  }
  return out;
}

// ---------- Suggestions shown on the review screen (the owner confirms or changes them) ----------

const title = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim().replace(/\b\w/g, (c) => c.toUpperCase());

/** Cleans a chat item name: "KHAAD maal" -> "Khaad", "khad med" -> "Khaad Med", "dhaaari" -> "Dhaari". */
export function cleanItem(s: string) {
  const t = s
    .toLowerCase()
    .replace(/[:\-]+/g, " ")
    .replace(/\bmaal\b/g, " ")
    .replace(/\bkhad\b/g, "khaad")
    .replace(/\bdha+ri\b/g, "dhaari")
    .replace(/\s+/g, " ")
    .trim();
  return title(t || s);
}

const GROUP_WORDS: [RegExp, string][] = [
  [/khaad/, "Khaad"],
  [/\bnet\b/, "Net"],
  [/filter|jhola/, "Filter"],
  [/bag|duffle|pitto|tracking|folding|hood/, "Bags"],
  [/vimal|vimla|rajshree|undergarment|garment/, "Undergarments"],
  [/dhaari/, "Dhaari"],
  [/tiffin/, "Tiffin"],
  [/denim/, "Denim"],
];

/** A suggested group from words in the item name, or "" when there's no clear match. */
export function suggestGroup(item: string) {
  const t = item.toLowerCase();
  const hits = GROUP_WORDS.filter(([re]) => re.test(t)).map(([, g]) => g);
  return hits.length >= 1 ? hits[0] : "";
}

export const cleanParty = (s: string) => title(s.replace(/[.]+$/, ""));
/** Key used to spot the same party written differently ("Mewa wala" / "Mewawala"). */
export const partyKey = (s: string) => s.toLowerCase().replace(/\b(bhai|sabh|sahab|saheb|wala|wale|ji)\b/g, "").replace(/[^a-z]/g, "");
