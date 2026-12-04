import { z } from "zod";
import { preflight, withUser } from "@/lib/mobile-api";
import { cancelDraft } from "@/lib/ai/drafts";

export const OPTIONS = preflight;

/** Cancel button on an entry the AI assistant prepared: nothing is saved. */
export const POST = withUser(async (req, user) => {
  const { draftId } = z.object({ draftId: z.number().int().positive() }).parse(await req.json());
  return cancelDraft(user, draftId);
});
