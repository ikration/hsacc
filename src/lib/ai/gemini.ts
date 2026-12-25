import "server-only";
// The only place that talks to Google Gemini. The API key is read from the server's environment
// (GEMINI_API_KEY) and never leaves the server: the portal and the app only ever call our own
// /api/mobile/assistant endpoints. The model and its settings come from the environment too, so the
// model can be upgraded without a code change.
import { ApiError } from "../mobile-api";
import { aiEnabled } from "./switch";
import { GoogleGenAI, ApiError as GenAiError, FunctionCallingConfigMode, ThinkingLevel, type Content, type FunctionDeclaration } from "@google/genai";

export const DEFAULT_MODEL = "gemini-3.8-flash";

export function aiConfig() {
  // "low" is the fastest level gemini-3.8-flash accepts (it dropped "minimal", which it refuses with a 400)
  const level = (process.env.GEMINI_THINKING ?? "low").toUpperCase();
  return {
    apiKey: process.env.GEMINI_API_KEY?.trim() || "",
    model: process.env.GEMINI_MODEL?.trim() || DEFAULT_MODEL,
    // per request to Gemini; a whole turn can make several (see MAX_STEPS in assistant.ts)
    timeoutMs: Math.min(60000, Math.max(5000, parseInt(process.env.GEMINI_TIMEOUT_MS ?? "", 10) || 25000)),
    thinking: (["MINIMAL", "LOW", "MEDIUM", "HIGH"].includes(level) ? level : "LOW") as "MINIMAL" | "LOW" | "MEDIUM" | "HIGH",
  };
}

/** A problem talking to Gemini, in words the shop can act on. */
export class AiUnavailable extends ApiError {
  constructor(message: string, status = 503) {
    super(status, message);
  }
}

/** Tokens one call used, as Gemini reports them. prompt includes audio; cached is the part of prompt read from Gemini's cache. */
export type Usage = { prompt: number; output: number; thinking: number; cached: number };
/** One step of the model: the content it returned, and what it cost in tokens. */
export type ModelStep = { content: Content; usage?: Usage };

/**
 * Price in US dollars per 1M tokens, to estimate cost per message. GEMINI_PRICE_INPUT / _OUTPUT /
 * _CACHED override; the defaults are gemini-3.8-flash's paid-tier prices (intro rates until the end of
 * 2026, then the standard ones). Thinking tokens are billed as output.
 */
export function aiPrices(at = new Date()) {
  const intro = at < new Date("2027-01-01T00:00:00Z");
  const env = (k: string, d: number) => {
    const v = parseFloat(process.env[k] ?? "");
    return Number.isFinite(v) && v >= 0 ? v : d;
  };
  return { input: env("GEMINI_PRICE_INPUT", intro ? 0.75 : 1.5), output: env("GEMINI_PRICE_OUTPUT", intro ? 3.75 : 7.5), cached: env("GEMINI_PRICE_CACHED", intro ? 0.075 : 0.15) };
}
export function costUsd(u: Usage, at = new Date()) {
  const p = aiPrices(at);
  const fresh = Math.max(0, u.prompt - u.cached);
  return (fresh * p.input + u.cached * p.cached + (u.output + u.thinking) * p.output) / 1e6;
}
/** deadline: time (ms since epoch) by which the call must be over, so the whole turn ends before the server cuts it off. */
export type ModelCall = (req: { system: string; contents: Content[]; tools: FunctionDeclaration[]; deadline?: number; maxOutputTokens?: number }) => Promise<ModelStep>;

let testModel: ModelCall | null = null;
/** Tests replace Gemini with a scripted model; never used in the app. */
export function setTestModel(m: ModelCall | null) {
  testModel = m;
}

let client: { key: string; ai: GoogleGenAI } | null = null;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function geminiReady() {
  return !!testModel || !!aiConfig().apiKey;
}

/** Calls the model once. Always asks for a function call (mode ANY), so the answer is structured. */
export const callModel: ModelCall = async (req) => {
  // the owner's switch: while AI is off nothing is ever sent to Gemini, whoever asks
  if (!(await aiEnabled())) throw new AiUnavailable("AI is switched off (Settings > Shop Agent usage).");
  if (testModel) return testModel(req);
  const cfg = aiConfig();
  if (!cfg.apiKey) throw new AiUnavailable("The AI assistant is not set up yet: the GEMINI_API_KEY setting is missing on the server.");
  if (!client || client.key !== cfg.apiKey) client = { key: cfg.apiKey, ai: new GoogleGenAI({ apiKey: cfg.apiKey }) };
  const ai = client.ai;
  // our own retry (the SDK's is off): at most 2 more tries, only for busy / server errors and timeouts
  let last: unknown;
  // a thinking level the model refuses (400) is retried once at "low" instead of failing every message
  let thinking = cfg.thinking;
  // and never past the turn's deadline: a request the server kills halfway shows the user no reason at all
  const left = () => (req.deadline ?? Infinity) - Date.now();
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) {
      const pause = attempt === 1 ? 800 : 2000;
      if (left() < pause + 5000) break;
      await sleep(pause);
    }
    const timeout = Math.min(cfg.timeoutMs, left() - 1000);
    if (timeout < 3000) {
      last = new AiUnavailable("The AI took too long to answer. Please try again.", 504);
      break;
    }
    try {
      const res = await ai.models.generateContent({
        model: cfg.model,
        contents: req.contents,
        config: {
          systemInstruction: req.system,
          tools: [{ functionDeclarations: req.tools }],
          toolConfig: { functionCallingConfig: { mode: FunctionCallingConfigMode.ANY } },
          thinkingConfig: { thinkingLevel: ThinkingLevel[thinking] },
          temperature: 0.2,
          ...(req.maxOutputTokens ? { maxOutputTokens: req.maxOutputTokens } : {}),
          httpOptions: { timeout, retryOptions: { attempts: 1 } },
        },
      });
      const content = res.candidates?.[0]?.content;
      if (!content?.parts?.length) {
        const why = res.promptFeedback?.blockReason ?? res.candidates?.[0]?.finishReason ?? "empty answer";
        throw new AiUnavailable(`The AI gave no answer (${why}). Please say it again in other words.`, 502);
      }
      const u = res.usageMetadata;
      return { content, usage: { prompt: u?.promptTokenCount ?? 0, output: u?.candidatesTokenCount ?? 0, thinking: u?.thoughtsTokenCount ?? 0, cached: u?.cachedContentTokenCount ?? 0 } };
    } catch (e) {
      last = e;
      const status = e instanceof GenAiError ? e.status : 0;
      const timeout = e instanceof Error && /timed? ?out|abort/i.test(e.message + e.name);
      if (status === 400 && thinking !== "LOW") {
        console.error("gemini: thinking level", thinking, "refused, using low:", (e as Error).message);
        thinking = "LOW";
        continue;
      }
      const retry = status === 429 || status === 500 || status === 503 || status === 504 || timeout;
      if (!retry) break;
    }
  }
  throw explain(last);
};

function explain(e: unknown): Error {
  if (e instanceof AiUnavailable) return e;
  if (e instanceof GenAiError) {
    if (e.status === 400 && /api key/i.test(e.message)) return new AiUnavailable("Gemini refused the API key. Check GEMINI_API_KEY in the server settings.");
    if (e.status === 401 || e.status === 403) return new AiUnavailable("Gemini refused the API key (no access). Check GEMINI_API_KEY in the server settings.");
    if (e.status === 404) return new AiUnavailable(`The Gemini model "${aiConfig().model}" was not found. Check GEMINI_MODEL in the server settings.`);
    if (e.status === 429) return new AiUnavailable("The AI is busy or its daily limit is used up. Please try again in a minute.", 429);
    if (e.status >= 500) return new AiUnavailable("Gemini is having a problem right now. Please try again in a minute.");
    console.error("gemini", e.status, e.message);
    return new AiUnavailable(`Gemini could not handle that (${e.status}). Please try again.`, 502);
  }
  if (e instanceof Error && /timed? ?out|abort/i.test(e.message + e.name)) return new AiUnavailable("The AI took too long to answer. Please try again.", 504);
  console.error("gemini", e);
  return new AiUnavailable("Could not reach the AI. Please check the internet and try again.");
}
