import { preflight, withUser } from "@/lib/mobile-api";
import { runTurn } from "@/lib/ai/assistant";
import { aiConfig, geminiReady } from "@/lib/ai/gemini";
import { aiEnabled } from "@/lib/ai/switch";

export const OPTIONS = preflight;
// a turn can take several Gemini calls
export const maxDuration = 60;

/**
 * Whether the assistant can answer, so the screens can say so up front. With AI off it always can
 * (from the app's own queries); voice messages need AI. `voice` is false then, and the screens hide the mic.
 */
export const GET = withUser(async () => {
  const ai = await aiEnabled();
  return { ready: ai ? geminiReady() : true, model: aiConfig().model, ai, voice: ai };
});

/**
 * One message to the AI assistant: { conversationId, text? | audio?, history }. Answers with what was
 * heard, the reply, and the entry it prepared (if any). Nothing is saved here unless the user said yes
 * to an entry shown before; see lib/ai/assistant.ts.
 */
export const POST = withUser(async (req, user) => runTurn(user, await req.json()));
