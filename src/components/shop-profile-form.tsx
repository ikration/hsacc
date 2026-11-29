"use client";
import { useState } from "react";
import { ActionForm, Submit } from "./forms";
import { saveShopProfile, saveShopLogo } from "@/lib/actions";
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
