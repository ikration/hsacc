"use server";
// Server action behind the "+ Add" option of the portal's dropdowns.
import { requireUser } from "./auth";
import { db } from "./db";
import { quickCreate, type QuickInput, type QuickResult } from "./quick-add";

export async function quickAdd(input: QuickInput): Promise<QuickResult> {
  let user;
  try {
    user = await requireUser();
  } catch {
    return { ok: false, error: "Please log in again." };
  }
  return quickCreate(user, input);
}

/** Active groups, for the new-item popup on screens that don't already have the list. */
export async function groupList(): Promise<{ id: number; name: string }[]> {
  await requireUser();
  return db.productGroup.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: "asc" } });
}
