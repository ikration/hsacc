import { z } from "zod";
import { preflight, withUser } from "@/lib/mobile-api";
import { listChats, loadChat } from "@/lib/ai/history";

export const OPTIONS = preflight;

/** Shop Agent chat history for the person logged in: the list of chats, or one chat with ?id=… */
export const GET = withUser(async (req, user) => {
  const id = new URL(req.url).searchParams.get("id");
  if (!id) return { chats: await listChats(user) };
  return loadChat(user, z.string().min(8).max(100).regex(/^[A-Za-z0-9-]+$/).parse(id));
});
