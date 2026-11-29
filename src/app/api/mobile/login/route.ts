import { z } from "zod";
import { createAppToken, verifyLogin } from "@/lib/auth";
import { json, preflight } from "@/lib/mobile-api";

export const OPTIONS = preflight;

/** Android app login: same users and passwords as the portal. Returns a session token (30 days). */
export async function POST(req: Request) {
  const body = z.object({ username: z.string().max(100), password: z.string().max(200) }).safeParse(await req.json().catch(() => null));
  if (!body.success || !body.data.username.trim() || !body.data.password) return json(req, { error: "Enter your username and password." }, 400);
  const user = await verifyLogin(body.data.username, body.data.password);
  if (!user) {
    await new Promise((r) => setTimeout(r, 400)); // slows down password guessing
    return json(req, { error: "Wrong username or password." }, 401);
  }
  const { token, expiresAt } = await createAppToken(user.id);
  return json(req, { token, expiresAt, user: { id: user.id, name: user.name, username: user.username, role: user.role } });
}
