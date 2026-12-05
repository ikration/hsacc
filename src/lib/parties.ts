import "server-only";
// Party master helpers: duplicate checks and possible-duplicate pairs for the owner to review.
// Nothing here changes data.
import { db } from "./db";
import { nameKey, isSimilar } from "./quick-add";
import type { Tx } from "./ledger";

/** Last 10 digits of a phone number ("" when too short to compare). */
export const phoneKey = (p: string | null | undefined) => {
  const d = (p ?? "").replace(/\D/g, "");
  return d.length >= 6 ? d.slice(-10) : "";
};

export const ROLE_LABEL = { CUSTOMER: "Customer", SUPPLIER: "Supplier", BOTH: "Customer & supplier" } as const;

type P = { id: number; name: string; phone: string | null; whatsapp: string | null; type: "CUSTOMER" | "SUPPLIER" | "BOTH"; active: boolean };

/** Other parties that look like the same business (same name ignoring case/spaces, same mobile, or a similar name). */
export function findLookalikes(name: string, phones: (string | null | undefined)[], rows: P[], exceptId?: number | null) {
  const k = nameKey(name);
  const ph = new Set(phones.map(phoneKey).filter(Boolean));
  const out: { id: number; name: string; why: string; exact: boolean }[] = [];
  for (const r of rows) {
    if (r.id === exceptId) continue;
    if (nameKey(r.name) === k) out.push({ id: r.id, name: r.name, why: "same name", exact: true });
    else if (ph.size && [r.phone, r.whatsapp].some((x) => ph.has(phoneKey(x)))) out.push({ id: r.id, name: r.name, why: `same mobile ${r.phone ?? r.whatsapp}`, exact: false });
    else if (isSimilar(name, r.name)) out.push({ id: r.id, name: r.name, why: "similar name", exact: false });
  }
  return out.slice(0, 6);
}

export type DuplicatePair = { a: P; b: P; reasons: string[]; score: number };

/**
 * Pairs of parties that may be the same business, for the owner to check. Only a suggestion:
 * nothing is merged unless the owner confirms each pair.
 */
export async function possibleDuplicates(tx: Tx = db): Promise<DuplicatePair[]> {
  const rows = await tx.party.findMany({ where: { mergedIntoId: null }, select: { id: true, name: true, phone: true, whatsapp: true, type: true, active: true }, orderBy: { name: "asc" } });
  const keyed = rows.map((r) => ({ r, k: nameKey(r.name), ph: [phoneKey(r.phone), phoneKey(r.whatsapp)].filter(Boolean) }));
  const out: DuplicatePair[] = [];
  for (let i = 0; i < keyed.length; i++) {
    for (let j = i + 1; j < keyed.length; j++) {
      const x = keyed[i], y = keyed[j];
      const reasons: string[] = [];
      let score = 0;
      if (x.k && x.k === y.k) {
        reasons.push("Same name");
        score += 3;
      } else if (isSimilar(x.r.name, y.r.name)) {
        reasons.push("Similar name");
        score += 1;
      }
      if (x.ph.some((p) => y.ph.includes(p))) {
        reasons.push("Same mobile number");
        score += 3;
      }
      if (!reasons.length) continue;
      if ((x.r.type === "CUSTOMER" && y.r.type === "SUPPLIER") || (x.r.type === "SUPPLIER" && y.r.type === "CUSTOMER")) reasons.push("One is a customer, the other a supplier");
      out.push({ a: x.r, b: y.r, reasons, score });
    }
  }
  return out.sort((p, q) => q.score - p.score || p.a.name.localeCompare(q.a.name));
}

export const SHOW = { "": "All parties", CUSTOMER: "Customers", SUPPLIER: "Suppliers", BOTH: "Both", receivable: "Receivable (In)", payable: "Payable (Out)" } as const;
export type Show = keyof typeof SHOW;
export const parseShow = (s?: string): Show => (s && s in SHOW ? (s as Show) : "");

type Row = { party: { name: string; type: string; phone: string | null; whatsapp: string | null; town: string | null; contactPerson: string | null; category: string | null; active: boolean }; receive: { gt(n: number): boolean }; pay: { gt(n: number): boolean } };
/** The Parties list filters, shared by the page and its PDF. */
export function filterParties<T extends Row>(rows: T[], f: { q?: string; show?: string; status?: string }) {
  const q = f.q?.toLowerCase().trim();
  const digits = q?.replace(/\D/g, "") ?? "";
  const show = parseShow(f.show);
  return rows.filter((r) => {
    const p = r.party;
    if (f.status === "active" && !p.active) return false;
    if (f.status === "inactive" && p.active) return false;
    if (show === "CUSTOMER" && p.type === "SUPPLIER") return false;
    if (show === "SUPPLIER" && p.type === "CUSTOMER") return false;
    if (show === "BOTH" && p.type !== "BOTH") return false;
    if (show === "receivable" && !r.receive.gt(0)) return false;
    if (show === "payable" && !r.pay.gt(0)) return false;
    if (!q) return true;
    const text = [p.name, p.town, p.contactPerson, p.category].filter(Boolean).join(" ").toLowerCase();
    if (q.split(/\s+/).every((w) => text.includes(w))) return true;
    return digits.length >= 3 && [p.phone, p.whatsapp].some((x) => (x ?? "").replace(/\D/g, "").includes(digits));
  });
}
