import { statementPdf, NotFound } from "@/lib/pdf/documents";
import { ApiError, preflight, withUser } from "@/lib/mobile-api";

export const OPTIONS = preflight;
export const runtime = "nodejs";

/** The branded party statement PDF (same as the portal's, same filters), as base64 so the app can save and share it. */
export const GET = withUser(async (req, _user, ctx: { params: Promise<{ id: string }> }) => {
  const id = parseInt((await ctx.params).id, 10) || 0;
  try {
    const r = await statementPdf(id, Object.fromEntries(new URL(req.url).searchParams));
    return { filename: r.filename, base64: Buffer.from(r.bytes).toString("base64") };
  } catch (e) {
    if (e instanceof NotFound) throw new ApiError(404, e.message);
    throw e;
  }
});
