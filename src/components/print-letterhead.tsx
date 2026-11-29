// Letterhead shown only when a page is printed (Ctrl+P / Print): logo and shop details from
// Settings → Shop Profile, matching the header of the branded PDFs.
import { getProfileText } from "@/lib/pdf/profile";

export async function PrintLetterhead({ title, number, date, to }: { title: string; number: string; date: string; to?: string[] }) {
  const p = await getProfileText();
  const contact = [p.shopPhone && `Phone: ${p.shopPhone}`, p.shopWhatsapp && `WhatsApp: ${p.shopWhatsapp}`].filter(Boolean).join("  ·  ");
  const web = [p.shopEmail && `Email: ${p.shopEmail}`, p.shopWebsite && `Web: ${p.shopWebsite}`].filter(Boolean).join("  ·  ");
  return (
    <div className="print-only mb-5 text-[#1f2430]">
      <div className="flex items-center gap-5 border-b-[3px] border-double border-navy pb-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/api/shop-logo" alt="" className="h-16 w-auto max-w-[170px] object-contain" />
        <div className="min-w-0 text-[12px] leading-snug text-[#5b6170]">
          <div className="text-[22px] font-bold leading-tight text-navy">{p.shopName}</div>
          {p.shopAddress && <div className="whitespace-pre-line">{p.shopAddress}</div>}
          {contact && <div>{contact}</div>}
          {web && <div>{web}</div>}
          {p.shopGst && <div className="font-semibold text-[#1f2430]">GSTIN: {p.shopGst}</div>}
          {p.shopOther && <div>{p.shopOther}</div>}
        </div>
      </div>
      <div className="mt-3 flex items-start justify-between gap-4">
        <div>
          <div className="text-[18px] font-bold uppercase tracking-wide text-navy">{title}</div>
          {to && to.filter(Boolean).length > 0 && (
            <div className="mt-1 text-[13px]"><span className="text-[#5b6170]">Bill to: </span><span className="font-semibold">{to[0]}</span>{to.slice(1).filter(Boolean).map((t) => <span key={t}> · {t}</span>)}</div>
          )}
        </div>
        <div className="text-right text-[13px]"><div className="font-bold">No. {number}</div><div>Date: {date}</div></div>
      </div>
    </div>
  );
}

/** Footer note / terms from Settings, printed at the end of the page. */
export async function PrintFooterNote() {
  const p = await getProfileText();
  if (!p.shopFooter.trim()) return null;
  return <div className="print-only mt-6 border-t border-line pt-2 text-[11px] whitespace-pre-line text-[#5b6170]">{p.shopFooter}</div>;
}
