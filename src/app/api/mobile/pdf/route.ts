import { NotFound } from "@/lib/pdf/documents";
import { makePdf, shareTo } from "@/lib/pdf/make";
import { ApiError, preflight, withUser } from "@/lib/mobile-api";

export const OPTIONS = preflight;
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Any of the portal's branded PDFs for the app (same ?doc= and filters as /api/pdf), as base64 with
 * its file name, so the app can save it to Downloads, open it or share it (`to`: the party it is about). Every role may download,
 * including view-only logins.
 */
export const GET = withUser(async (req) => {
  const sp = Object.fromEntries(new URL(req.url).searchParams);
  try {
    const [r, to] = await Promise.all([makePdf(sp), shareTo(sp)]);
    if (!r) throw new ApiError(400, "Unknown document.");
    return { filename: r.filename, base64: Buffer.from(r.bytes).toString("base64"), to };
  } catch (e) {
    if (e instanceof NotFound) throw new ApiError(404, e.message);
    if (e instanceof ApiError) throw e;
    console.error("mobile pdf", e);
    throw new ApiError(500, "Could not make the PDF. Please try again.");
  }
});
