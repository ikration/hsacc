// Was the answer what the user asked for? Judged without AI, from what happened next in the
// conversation: the user saying it was wrong ("galat", "ye nahi"), asking the same thing again in
// other words straight after, the agent not understanding, or an answer with nothing in it.
import { clean } from "./router";
import { sound } from "./match";

// "that's wrong", "not this", "maine ye nahi pucha", "galat hai"
export const NEGATIVE = /\b(galat|galt|wrong|incorrect|not this|not that|not what i|ye nahi|yeh nahi|woh nahi|aisa nahi|nahi ye|maine ye nahi|maine yeh nahi|nahi pucha|nahi poocha|didn t ask|did not ask|sahi nahi|theek nahi|thik nahi)\b/;
// an answer that found nothing (often the wrong question was answered)
export const EMPTY_REPLY = /(couldn't find|could not find|nahi mila|no entries|0 entries|\(0\)|nothing (found|to show)|koi entry nahi|kuch nahi mila)/i;
const FILL = new Set(["ka", "ki", "ke", "hai", "hain", "kya", "batao", "bata", "dikhao", "do", "please", "zara", "bhai", "ji", "the", "a", "is", "me", "mein", "se", "to", "of", "aur", "and", "abhi", "kitna", "kitne", "kitni", "how", "what", "much", "many", "show", "tell"]);

/** The meaningful words of a message, roughly spelled (sound keys), without filler words. */
export const wordsOf = (s: string) => new Set(clean(s).split(" ").filter((x) => x && !FILL.has(x)).map(sound).filter(Boolean));

/** 0 to 1: how much two messages share the same words (roughly spelled, order ignored). */
export function similarity(a: string, b: string): number {
  const w = (s: string) => new Set(clean(s).split(" ").filter((x) => x && !FILL.has(x)).map(sound).filter(Boolean));
  const x = w(a), y = w(b);
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const v of x) if (y.has(v)) both++;
  return both / Math.min(x.size, y.size);
}

export type Judged = { quality: "good" | "bad" | "empty"; why: string };
/** One message and its answer, as the log keeps it. */
export type Seen = { heard: string | null; reply?: string | null; route?: string | null; outcome?: string | null; intent?: string | null; at: Date };

/** The next message counts as a reaction to an answer only if it came soon after. */
export const REACTION_MS = 3 * 60000;

/** The answer helped nobody: not understood, failed, or found nothing. */
export const missed = (t: Seen) => t.outcome === "not_understood" || t.outcome === "failed" || t.outcome === "error" || (!!t.reply && EMPTY_REPLY.test(t.reply));

/**
 * Was the next message a sign that this answer was wrong? Yes when the user said so ("galat", "ye nahi
 * pucha"), or asked the same thing again in other words and either got a different kind of answer
 * or had got nothing useful the first time. Asking again with more detail for the same kind of
 * answer ("aaj ki sale" then "aaj ki cash sale") is not a complaint.
 */
export function reaction(prev: Seen, next: Seen): string | null {
  if (!next.heard || next.route === "followup") return null;
  if (next.at.getTime() - prev.at.getTime() > REACTION_MS) return null;
  const t = clean(next.heard);
  if (NEGATIVE.test(t)) return "The user said the answer was wrong.";
  if (!prev.heard || clean(prev.heard) === t || similarity(prev.heard, next.heard) < 0.6) return null;
  if (next.intent && next.intent !== prev.intent) return `The user asked again in other words and needed ${next.intent} instead of ${prev.intent || "no answer"}.`;
  if (missed(prev)) return "The user asked again in other words after an answer that didn't help.";
  return null;
}

/** Judges one answer from the message that came after it (if any). */
export function judge(turn: Seen, next: Seen | null): Judged {
  if (turn.outcome === "not_understood") return { quality: "bad", why: "The agent didn't understand." };
  if (turn.outcome === "failed" || turn.outcome === "error") return { quality: "bad", why: "The answer failed." };
  const r = next ? reaction(turn, next) : null;
  if (r) return { quality: "bad", why: r };
  if (turn.reply && EMPTY_REPLY.test(turn.reply)) return { quality: "empty", why: "The answer found nothing." };
  return { quality: "good", why: "No sign of a problem." };
}

/**
 * When a wrong answer was followed by a rephrase that worked, the original wording can be taught the
 * answer that worked, but only if it was a different kind of answer (or the first one helped
 * nobody). Same kind with other values ("galat, kal ki sale") is a change of details, not a fix.
 */
export function canTeach(prev: Seen, nextOp: string) {
  return !!prev.heard && (prev.intent !== nextOp || missed(prev));
}
