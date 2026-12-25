import "server-only";
// What one Shop Agent message shares while it is being answered:
//   - the shop's names (parties, items, groups, expense heads, taught names), read once in a single
//     query instead of once per pattern tried. Read afresh for every message, so a party or item
//     added a moment ago is always found;
//   - a trace of what the query really used (dates, the party / item found), for the question log.
import { AsyncLocalStorage } from "node:async_hooks";
import { db } from "../db";
import { nameKey } from "../quick-add";

export type PartyName = { id: number; name: string; town: string | null; phone: string | null; whatsapp: string | null };
export type ItemName = { id: number; name: string; unit: string; code: string | null; group: string | null };
export type Names = { parties: PartyName[]; items: ItemName[]; groups: { id: number; name: string }[]; categories: { id: number; name: string }[]; aliases: { kind: string; said: string; targetId: number }[] };
type Store = { names?: Promise<Names>; trace: Record<string, unknown> };

const store = new AsyncLocalStorage<Store>();
export const withTurn = <T>(fn: () => Promise<T>) => store.run({ trace: {} }, fn);

async function load(): Promise<Names> {
  const [r] = await db.$queryRaw<{ [K in keyof Names]: Names[K] | null }[]>`
    SELECT
      (SELECT json_agg(json_build_object('id', p."id", 'name', p."name", 'town', p."town", 'phone', p."phone", 'whatsapp', p."whatsapp") ORDER BY p."id") FROM "Party" p WHERE p."active" AND p."mergedIntoId" IS NULL) AS parties,
      (SELECT json_agg(json_build_object('id', i."id", 'name', i."name", 'unit', i."unit", 'code', i."code", 'group', g."name") ORDER BY i."id") FROM "Product" i LEFT JOIN "ProductGroup" g ON g."id" = i."groupId" WHERE i."active") AS items,
      (SELECT json_agg(json_build_object('id', g."id", 'name', g."name") ORDER BY g."id") FROM "ProductGroup" g WHERE g."active") AS groups,
      (SELECT json_agg(json_build_object('id', c."id", 'name', c."name") ORDER BY c."id") FROM "ExpenseCategory" c) AS categories,
      (SELECT json_agg(json_build_object('kind', a."kind", 'said', a."said", 'targetId', a."targetId")) FROM "AiAlias" a) AS aliases`;
  return { parties: r.parties ?? [], items: r.items ?? [], groups: r.groups ?? [], categories: r.categories ?? [], aliases: r.aliases ?? [] };
}

/** The shop's names: read once per message (outside a message, read every time). */
export function shopNames(): Promise<Names> {
  const s = store.getStore();
  if (!s) return load();
  if (!s.names) {
    s.names = load();
    s.names.catch(() => {}); // whoever awaits it gets the error; it must not also be unhandled
  }
  return s.names;
}

/** The record these words were taught to mean (alias.ts), from the names already read. */
export function taught(n: Names, kind: "item" | "party", said: string): number | null {
  const k = nameKey(said);
  return k.length < 2 ? null : (n.aliases.find((a) => a.kind === kind && a.said === k)?.targetId ?? null);
}

/** Notes a filter the running query used. */
export function note(values: Record<string, unknown>) {
  const s = store.getStore();
  if (s) Object.assign(s.trace, values);
}
/** The filters noted since the last call. */
export function takeTrace(): Record<string, unknown> {
  const s = store.getStore();
  if (!s) return {};
  const t = s.trace;
  s.trace = {};
  return t;
}
