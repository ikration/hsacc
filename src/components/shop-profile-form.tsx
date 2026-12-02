"use client";
import { useState } from "react";
import { ActionForm, Submit } from "./forms";
import { saveShopProfile, saveShopLogo, savePaymentDetails } from "@/lib/actions";
import { Field, inputCls, btnGhost, btnDanger } from "./ui";

type Profile = { shopName: string; shopAddress: string; shopPhone: string; shopWhatsapp: string; shopEmail: string; shopWebsite: string; shopGst: string; shopOther: string; shopFooter: string };

/** Settings → Shop Profile / Business Details: printed in the header of every PDF. */
export function ShopProfileForm({ p }: { p: Profile }) {
  return (
    <ActionForm action={saveShopProfile} className="grid gap-3 sm:grid-cols-2">
      <Field label="Shop name"><input name="shopName" defaultValue={p.shopName} required maxLength={80} className={inputCls} /></Field>
      <Field label="GST number (optional)"><input name="shopGst" defaultValue={p.shopGst} maxLength={20} autoCapitalize="characters" className={inputCls} placeholder="e.g. 23ABCDE1234F1Z5" /></Field>
      <Field label="Address" className="sm:col-span-2"><textarea name="shopAddress" defaultValue={p.shopAddress} maxLength={300} rows={2} className={inputCls} placeholder="Shop no., street, town, district, PIN" /></Field>
      <Field label="Phone number"><input name="shopPhone" type="tel" defaultValue={p.shopPhone} maxLength={40} className={inputCls} /></Field>
      <Field label="WhatsApp number"><input name="shopWhatsapp" type="tel" defaultValue={p.shopWhatsapp} maxLength={40} className={inputCls} /></Field>
      <Field label="Email address"><input name="shopEmail" type="email" defaultValue={p.shopEmail} maxLength={120} className={inputCls} /></Field>
      <Field label="Website (optional)"><input name="shopWebsite" defaultValue={p.shopWebsite} maxLength={120} className={inputCls} placeholder="www.example.com" /></Field>
      <Field label="Other business details (optional)" className="sm:col-span-2"><input name="shopOther" defaultValue={p.shopOther} maxLength={300} className={inputCls} placeholder="e.g. Wholesale & retail · Mon–Sat 9 am to 9 pm" /></Field>
      <Field label="Footer note / terms & conditions (optional)" className="sm:col-span-2"><textarea name="shopFooter" defaultValue={p.shopFooter} maxLength={1000} rows={3} className={inputCls} placeholder="e.g. Goods once sold will not be taken back. Subject to local jurisdiction." /></Field>
      <div className="sm:col-span-2"><Submit>Save shop profile</Submit></div>
    </ActionForm>
  );
}

/** Upload, replace or remove the logo used on PDFs. Without one, the default Husaini Shop logo is used. */
export function ShopLogoForm({ logo }: { logo: string | null }) {
  const [preview, setPreview] = useState<string | null>(null);
  const shown = preview ?? logo ?? "/logo.png";
  return (
    <div className="grid gap-3 sm:grid-cols-[220px_1fr] sm:items-start">
      <div className="flex h-28 items-center justify-center rounded-lg border border-line bg-white p-2">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={shown} alt="Shop logo" className="max-h-full max-w-full object-contain" />
      </div>
      <div className="space-y-2">
        <p className="text-sm text-mute">{logo ? "Your uploaded logo is used on every PDF." : "No logo uploaded: PDFs use the default Husaini Shop logo."} PNG or JPG, up to 1 MB. A wide logo on a white or clear background looks best.</p>
        <ActionForm action={saveShopLogo} resetOnOk className="flex flex-wrap items-end gap-2">
          <input
            type="file"
            name="logo"
            accept="image/png,image/jpeg"
            required
            className="block max-w-full text-sm file:mr-2 file:rounded-lg file:border file:border-line file:bg-white file:px-3 file:py-2"
            onChange={(e) => {
              const f = e.target.files?.[0];
              setPreview(f ? URL.createObjectURL(f) : null);
            }}
          />
          <Submit className={btnGhost}>{logo ? "Replace logo" : "Upload logo"}</Submit>
        </ActionForm>
        {logo && (
          <ActionForm action={saveShopLogo}>
            <input type="hidden" name="remove" value="1" />
            <Submit className={btnDanger}>Remove logo</Submit>
          </ActionForm>
        )}
      </div>
    </div>
  );
}

type PaymentProps = { bankHolder: string; bankAccount: string; bankName: string; bankIfsc: string; payQrName: string; bankShow: boolean; qrShow: boolean; customQr: boolean };
const BANK_FIELDS = [
  ["bankHolder", "Account holder name", 100],
  ["bankAccount", "Account number", 40],
  ["bankName", "Bank name", 100],
  ["bankIfsc", "IFSC code", 20],
] as const;

/**
 * Settings → Payment details: bank details and payment QR printed in the "Payment details" section
 * of sales invoice PDFs, each switched on or off on its own, with a live preview of that section.
 */
export function PaymentDetailsForm({ p }: { p: PaymentProps }) {
  const [v, setV] = useState(p);
  const [qrPreview, setQrPreview] = useState<string | null>(null);
  const set = (k: keyof PaymentProps, val: string | boolean) => setV((o) => ({ ...o, [k]: val }));
  const qrSrc = qrPreview ?? "/api/pay-qr";
  const bankRows = BANK_FIELDS.map(([k, label]) => [label, v[k]] as const).filter(([, x]) => x.trim());
  const showBank = v.bankShow && bankRows.length > 0;
  return (
    <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
      <div className="space-y-3">
        <ActionForm action={savePaymentDetails} className="space-y-3">
          <label className="flex items-center gap-2 text-sm font-semibold">
            <input type="checkbox" name="bankShow" checked={v.bankShow} onChange={(e) => set("bankShow", e.target.checked)} className="h-4 w-4" /> Show bank details on invoices
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            {BANK_FIELDS.map(([k, label, max]) => (
              <Field key={k} label={label}>
                <input name={k} value={v[k]} onChange={(e) => set(k, e.target.value)} maxLength={max} className={inputCls} autoComplete="off" />
              </Field>
            ))}
          </div>
          <label className="flex items-center gap-2 pt-1 text-sm font-semibold">
            <input type="checkbox" name="qrShow" checked={v.qrShow} onChange={(e) => set("qrShow", e.target.checked)} className="h-4 w-4" /> Show payment QR on invoices
          </label>
          <Field label="QR display name (printed under the QR)">
            <input name="payQrName" value={v.payQrName} onChange={(e) => set("payQrName", e.target.value)} maxLength={100} className={inputCls} />
          </Field>
          <div>
            <p className="mb-1 text-sm text-mute">{p.customQr ? "Your uploaded QR is used." : "Using the shop's PhonePe QR."} To change it, choose a PNG or JPG (up to 1 MB), cropped close to the QR.</p>
            <input
              type="file"
              name="qr"
              accept="image/png,image/jpeg"
              className="block max-w-full text-sm file:mr-2 file:rounded-lg file:border file:border-line file:bg-white file:px-3 file:py-2"
              onChange={(e) => {
                const f = e.target.files?.[0];
                setQrPreview(f ? URL.createObjectURL(f) : null);
              }}
            />
          </div>
          <Submit>Save payment details</Submit>
        </ActionForm>
        {p.customQr && (
          <ActionForm action={savePaymentDetails}>
            <input type="hidden" name="op" value="reset-qr" />
            <Submit className={btnDanger}>Use the shop&apos;s PhonePe QR again</Submit>
          </ActionForm>
        )}
      </div>

      <div>
        <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-mute">Preview on the invoice</div>
        {!showBank && !v.qrShow ? (
          <p className="rounded-lg border border-dashed border-line p-4 text-sm text-mute">Both are switched off: the invoice will have no payment details section.</p>
        ) : (
          <div className="overflow-hidden rounded-lg border border-line bg-white text-[#1f2430]">
            <div className="bg-tint px-3 py-1.5 text-[11px] font-bold tracking-wide text-navy">PAYMENT DETAILS</div>
            <div className={`grid gap-3 p-3 ${showBank && v.qrShow ? "sm:grid-cols-[1fr_12rem]" : ""}`}>
              {showBank && (
                <div className="min-w-0">
                  <div className="mb-1.5 border-b border-line pb-1 text-[11px] font-bold text-navy">Bank details</div>
                  <dl className="space-y-1.5 text-[13px]">
                    {bankRows.map(([k, x]) => (
                      <div key={k}>
                        <dt className="text-[11px] text-mute">{k}</dt>
                        <dd className="font-semibold [overflow-wrap:anywhere]">{x}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              )}
              {v.qrShow && (
                <div className={`text-center ${showBank ? "sm:border-l sm:border-line sm:pl-3" : ""}`}>
                  <div className="mb-1.5 border-b border-line pb-1 text-[11px] font-bold text-navy">Scan to Pay</div>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={qrSrc} alt="Payment QR" className="mx-auto h-32 w-32 object-contain" />
                  {v.payQrName.trim() && <div className="mt-1 text-[12px] font-bold">{v.payQrName}</div>}
                  <div className="text-[11px] text-mute">Scan to Pay with any UPI app</div>
                </div>
              )}
            </div>
          </div>
        )}
        <p className="mt-2 text-xs text-mute">Shown on sales invoice PDFs (portal and app) made after saving. Sales returns (credit notes) don&apos;t show it.</p>
      </div>
    </div>
  );
}
