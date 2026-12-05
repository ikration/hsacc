import { preflight, withUser } from "@/lib/mobile-api";
import { runTurn } from "@/lib/ai/assistant";
import { aiConfig, geminiReady } from "@/lib/ai/gemini";

export const OPTIONS = preflight;
// a turn can take several Gemini calls
export const maxDuration = 60;

/** Whether the assistant is set up (GEMINI_API_KEY present), so the screens can say so up front. */
export const GET = withUser(async () => ({ ready: geminiReady(), model: aiConfig().model }));

/**
 * One message to the AI assistant: { conversationId, text? | audio?, history }. Answers with what was
 * heard, the reply, and the entry it prepared (if any). Nothing is saved here unless the user said yes
 * to an entry shown before; see lib/ai/assistant.ts.
 */
export const POST = withUser(async (req, user) => runTurn(user, await req.json()));
