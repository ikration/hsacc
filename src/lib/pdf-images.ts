"use client";
// Turns one of the portal's PDFs into JPEG pictures in the browser, one per page, for sharing on WhatsApp.
// pdf.js is loaded only when a picture is asked for.

/** Longer reports are only sent as PDF: too many pictures for a chat. */
export const MAX_IMAGE_PAGES = 30;
const SCALE = 2.6; // an A4 page is about 1550 px wide: small text stays readable when zoomed

export type PageImage = { file: File; canvas: HTMLCanvasElement };

export async function pdfToJpegs(pdf: Blob, pdfName: string): Promise<PageImage[]> {
  const lib = await import("pdfjs-dist/legacy/build/pdf.mjs");
  if (!lib.GlobalWorkerOptions.workerPort) lib.GlobalWorkerOptions.workerPort = new Worker(new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url), { type: "module" });
  const doc = await lib.getDocument({ data: new Uint8Array(await pdf.arrayBuffer()) }).promise;
  try {
    if (doc.numPages > MAX_IMAGE_PAGES) throw new Error(`This has ${doc.numPages} pages, too many for pictures. Send it as PDF.`);
    const base = pdfName.replace(/\.pdf$/i, "");
    const out: PageImage[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const viewport = page.getViewport({ scale: SCALE });
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      await page.render({ canvas, viewport, background: "#ffffff" }).promise;
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.92));
      if (!blob) throw new Error("Could not make the picture. Send it as PDF.");
      out.push({ canvas, file: new File([blob], doc.numPages > 1 ? `${base}-${n}.jpg` : `${base}.jpg`, { type: "image/jpeg" }) });
    }
    return out;
  } finally {
    // the worker is shared by later documents, so only this document is closed
    await doc.cleanup().catch(() => {});
  }
}
