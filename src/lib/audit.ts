import type { Prisma } from "@prisma/client";
import type { CurrentUser } from "./auth";

type Tx = Prisma.TransactionClient;

// Decimal and Date values become plain strings so the history is readable JSON.
const plain = (v: unknown) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

export async function audit(
  tx: Tx,
  user: CurrentUser,
  entity: string,
  entityId: number,
  action: "create" | "edit" | "cancel" | "close" | "reopen" | "delete",
  summary: string,
  before?: unknown,
  after?: unknown,
) {
  await tx.auditLog.create({
    data: { entity, entityId, action, summary, before: plain(before), after: plain(after), userId: user.id, userName: user.name },
  });
}

/** Many short History lines at once (no before / after). */
export async function auditMany(tx: Tx, user: CurrentUser, entity: string, rows: { entityId: number; action: "edit"; summary: string }[]) {
  await tx.auditLog.createMany({ data: rows.map((r) => ({ entity, ...r, userId: user.id, userName: user.name })) });
}
