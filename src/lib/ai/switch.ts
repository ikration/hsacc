// The AI on / off switch for Shop Agent (owner: Settings > Shop Agent usage). It is OFF unless the
// owner turns it on: questions are then answered only by the app's own predefined queries, and
// callModel (gemini.ts), the single door to Gemini, refuses every call. Nothing of the AI code is
// removed: switched on, Gemini again reads voice messages and the questions the app's own queries
// don't understand.
import { db } from "../db";

export const AI_ENABLED_KEY = "aiEnabled";

export async function aiEnabled(): Promise<boolean> {
  return (await db.setting.findUnique({ where: { key: AI_ENABLED_KEY }, select: { value: true } }))?.value === "1";
}
