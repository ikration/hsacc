// Names the Shop Agent has learned from the shop's own use: when someone picks a record from a
// "which one?" or "did you mean?" list, the words they said point to that record from then on
// (for everyone in the shop). No AI involved; plain lookups.
import { db } from "../db";
import { nameKey } from "../quick-add";

export type AliasKind = "item" | "party";

/** The record these words were taught to mean, if any. */
export async function aliasFor(kind: AliasKind, said: string): Promise<number | null> {
  const k = nameKey(said);
  if (k.length < 2) return null;
  const a = await db.aiAlias.findUnique({ where: { kind_said: { kind, said: k } }, select: { targetId: true } });
  return a?.targetId ?? null;
}

/** Remembers that these words mean this record (the latest pick wins). */
export async function learnAlias(kind: AliasKind, said: string, targetId: number, name: string, userId: number) {
  const k = nameKey(said);
  if (k.length < 2 || /^\d+$/.test(k) || k === nameKey(name)) return;
  await db.aiAlias
    .upsert({
      where: { kind_said: { kind, said: k } },
      create: { kind, said: k, targetId, userId },
      update: { targetId, userId, uses: { increment: 1 }, at: new Date() },
    })
    .catch((e) => console.error("ai alias", e));
}

/** The record ids taught for any of these words (for the fixed-pattern router). */
export async function aliasExists(kind: AliasKind, said: string) {
  return (await aliasFor(kind, said)) != null;
}
