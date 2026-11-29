// The shop logo for printed pages: the one uploaded in Settings, or the default Husaini Shop logo.
import { getUser } from "@/lib/auth";
import { decodeLogo, getLogoDataUrl } from "@/lib/pdf/profile";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  if (!(await getUser())) return new Response("Please log in", { status: 401 });
  const logo = decodeLogo(await getLogoDataUrl());
  if (!logo) return Response.redirect(new URL("/logo.png", req.url), 302);
  return new Response(Buffer.from(logo.bytes), { headers: { "Content-Type": logo.type === "png" ? "image/png" : "image/jpeg", "Cache-Control": "private, no-cache" } });
}
