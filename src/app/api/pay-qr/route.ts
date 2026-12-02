// The payment QR for the Settings preview: the one uploaded in Settings, or the shop's PhonePe QR.
import { getUser } from "@/lib/auth";
import { decodeLogo, getPaymentSettings } from "@/lib/pdf/profile";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  if (!(await getUser())) return new Response("Please log in", { status: 401 });
  const qr = decodeLogo((await getPaymentSettings()).qrImage);
  if (!qr) return Response.redirect(new URL("/pay-qr.png", req.url), 302);
  return new Response(Buffer.from(qr.bytes), { headers: { "Content-Type": qr.type === "png" ? "image/png" : "image/jpeg", "Cache-Control": "private, no-cache" } });
}
