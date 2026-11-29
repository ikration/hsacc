import { statementPdf, NotFound } from "@/lib/pdf/documents";
import { ApiError, preflight, withUser } from "@/lib/mobile-api";

export const OPTIONS = preflight;
export const runtime = "nodejs";

/** The branded statement PDF (same as the portal's), as base64 so the app can save and share it. */
export const GET = withUser(async (_req, _user, ctx: { params: Promise<{ id: string }> }) => {
  const id = parseInt((await ctx.params).id, 10) || 0;
  try {
    const r = await statementPdf(id);
    return { filename: r.filename, base64: Buffer.from(r.bytes).toString("base64") };
  } catch (e) {
    if (e instanceof NotFound) throw new ApiError(404, e.message);
    throw e;
  }
});
