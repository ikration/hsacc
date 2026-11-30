"use server";
// Server action behind the "+ Add" option of the portal's dropdowns.
import { requireUser } from "./auth";
import { VIEW_ONLY } from "./roles";
import { db } from "./db";
import { quickCreate, type QuickInput, type QuickResult } from "./quick-add";

export async function quickAdd(input: QuickInput): Promise<QuickResult> {
  let user;
  try {
    user = await requireUser();
  } catch {
    return { ok: false, error: "Please log in again." };
  }
  if (user.role === "VIEWER") return { ok: false, error: VIEW_ONLY };
  return quickCreate(user, input);
}

/** Active groups, for the new-item popup on screens that don't already have the list. */
export async function groupList(): Promise<{ id: number; name: string }[]> {
  await requireUser();
  return db.productGroup.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: "asc" } });
}
