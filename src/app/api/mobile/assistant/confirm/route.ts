import { z } from "zod";
import { preflight, withEditor } from "@/lib/mobile-api";
import { confirmDraft } from "@/lib/ai/drafts";

export const OPTIONS = preflight;

/** Confirm button on an entry the AI assistant prepared: saves it through the app's own save, once. */
export const POST = withEditor(async (req, user) => {
  const { draftId } = z.object({ draftId: z.number().int().positive() }).parse(await req.json());
  return confirmDraft(user, draftId, "tap");
});
