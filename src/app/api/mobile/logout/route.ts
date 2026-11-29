import { destroyAppToken } from "@/lib/auth";
import { json, preflight } from "@/lib/mobile-api";

export const OPTIONS = preflight;

/** Ends this phone's session on the server. */
export async function POST(req: Request) {
  await destroyAppToken();
  return json(req, { ok: true });
}
