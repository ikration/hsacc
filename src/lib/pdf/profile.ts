// Shop profile (business details and logo) used on every PDF. Stored in the Setting table, so a
// change in Settings shows on every PDF made afterwards.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { db } from "../db";
import { DEFAULTS } from "../settings";

export const PROFILE_FIELDS = {
  shopAddress: "Address",
  shopPhone: "Phone",
  shopWhatsapp: "WhatsApp",
  shopEmail: "Email",
  shopWebsite: "Website",
  shopGst: "GST number",
  shopOther: "Other business details",
  shopFooter: "Footer note / terms & conditions",
} as const;
export type ProfileField = keyof typeof PROFILE_FIELDS;

/** Setting key holding the uploaded logo as a data URL (PNG or JPEG). */
export const LOGO_KEY = "shopLogo";
export const LOGO_MAX_BYTES = 1024 * 1024;

/**
 * Payment details printed on sales invoices: bank details and the payment QR, each switched on or
 * off on its own in Settings. The values below are only the starting values until the owner saves.
 */
export const PAYMENT_FIELDS = {
  bankHolder: { label: "Account holder name", initial: "Qutub Khan Mahidpurwala", max: 100 },
  bankAccount: { label: "Account number", initial: "68150100007051", max: 40 },
  bankName: { label: "Bank name", initial: "Bank Of Baroda", max: 100 },
  bankIfsc: { label: "IFSC code", initial: "BARB0VJUJJA", max: 20 },
  payQrName: { label: "QR display name", initial: "QUTUB KHAN MAHIDPUR WALA", max: 100 },
} as const;
export type PaymentField = keyof typeof PAYMENT_FIELDS;
export const BANK_SHOW_KEY = "bankShow";
export const PAYQR_SHOW_KEY = "payQrShow";
/** Uploaded QR image as a data URL; without one the shop's PhonePe QR (public/pay-qr.png) is used. */
export const PAYQR_KEY = "payQr";

export type PaymentSettings = Record<PaymentField, string> & { bankShow: boolean; qrShow: boolean; qrImage: string | null };

type Img = { bytes: Uint8Array; type: "png" | "jpg"; custom: boolean };
export type Payment = {
  /** null when switched off or empty */
  bank: { holder: string; account: string; bank: string; ifsc: string } | null;
  qr: (Img & { name: string }) | null;
};
/** signature: the shop's signature printed on its side of invoices and receipts (public/signature.png). */
export type ShopProfile = { shopName: string; logo: Img | null; payment: Payment; signature: Img | null } & Record<ProfileField, string>;

let defaultLogo: Promise<Uint8Array | null> | null = null;
/** The Husaini Shop logo that ships with the portal (public/logo.png). */
function bundledLogo() {
  defaultLogo ??= readFile(path.join(process.cwd(), "public/logo.png")).then(
    (b) => new Uint8Array(b),
    () => null,
  );
  return defaultLogo;
}

let defaultSig: Promise<Uint8Array | null> | null = null;
/** The shop's signature that ships with the portal (public/signature.png, transparent background). */
function bundledSignature() {
  defaultSig ??= readFile(path.join(process.cwd(), "public/signature.png")).then(
    (b) => new Uint8Array(b),
    () => null,
  );
  return defaultSig;
}

let defaultQr: Promise<Uint8Array | null> | null = null;
/** The shop's PhonePe UPI QR that ships with the portal (public/pay-qr.png). */
function bundledQr() {
  defaultQr ??= readFile(path.join(process.cwd(), "public/pay-qr.png")).then(
    (b) => new Uint8Array(b),
    () => null,
  );
  return defaultQr;
}

/** Image type from the file's first bytes; only PNG and JPEG can go into a PDF. */
export function imageType(b: Uint8Array): "png" | "jpg" | null {
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  return null;
}

export function decodeLogo(dataUrl: string | undefined | null) {
  const m = dataUrl?.match(/^data:image\/(png|jpeg);base64,(.+)$/);
  if (!m) return null;
  const bytes = new Uint8Array(Buffer.from(m[2], "base64"));
  const type = imageType(bytes);
  return type ? { bytes, type } : null;
}

/** Text fields only (no logo), for the Settings form. */
export async function getProfileText(): Promise<{ shopName: string } & Record<ProfileField, string>> {
  const rows = await db.setting.findMany({ where: { key: { in: ["shopName", ...Object.keys(PROFILE_FIELDS)] } } });
  const out = { shopName: DEFAULTS.shopName, ...Object.fromEntries(Object.keys(PROFILE_FIELDS).map((k) => [k, ""])) } as { shopName: string } & Record<ProfileField, string>;
  for (const r of rows) (out as Record<string, string>)[r.key] = r.value;
  return out;
}

export async function getLogoDataUrl(): Promise<string | null> {
  return (await db.setting.findUnique({ where: { key: LOGO_KEY } }))?.value ?? null;
}

/** Bank details and QR settings exactly as saved (starting values until first saved). */
export async function getPaymentSettings(): Promise<PaymentSettings> {
  const keys = [...Object.keys(PAYMENT_FIELDS), BANK_SHOW_KEY, PAYQR_SHOW_KEY, PAYQR_KEY];
  const rows = await db.setting.findMany({ where: { key: { in: keys } } });
  const v = new Map(rows.map((r) => [r.key, r.value]));
  const fields = Object.fromEntries(Object.entries(PAYMENT_FIELDS).map(([k, f]) => [k, v.get(k) ?? f.initial])) as Record<PaymentField, string>;
  return { ...fields, bankShow: v.get(BANK_SHOW_KEY) !== "0", qrShow: v.get(PAYQR_SHOW_KEY) !== "0", qrImage: v.get(PAYQR_KEY) ?? null };
}

async function getPayment(): Promise<Payment> {
  const s = await getPaymentSettings();
  const bank = s.bankShow && [s.bankHolder, s.bankAccount, s.bankName, s.bankIfsc].some((x) => x.trim()) ? { holder: s.bankHolder, account: s.bankAccount, bank: s.bankName, ifsc: s.bankIfsc } : null;
  let qr: Payment["qr"] = null;
  if (s.qrShow) {
    const custom = decodeLogo(s.qrImage);
    if (custom) qr = { ...custom, custom: true, name: s.payQrName };
    else {
      const b = await bundledQr();
      const t = b && imageType(b);
      if (b && t) qr = { bytes: b, type: t, custom: false, name: s.payQrName };
    }
  }
  return { bank, qr };
}

export async function getShopProfile(): Promise<ShopProfile> {
  const [text, logoUrl, payment, sigBytes] = await Promise.all([getProfileText(), getLogoDataUrl(), getPayment(), bundledSignature()]);
  const sigType = sigBytes && imageType(sigBytes);
  const signature: ShopProfile["signature"] = sigBytes && sigType ? { bytes: sigBytes, type: sigType, custom: false } : null;
  const custom = decodeLogo(logoUrl);
  let logo: ShopProfile["logo"] = custom ? { ...custom, custom: true } : null;
  if (!logo) {
    const b = await bundledLogo();
    const t = b && imageType(b);
    if (b && t) logo = { bytes: b, type: t, custom: false };
  }
  return { ...text, logo, payment, signature };
}

/** "Husaini Shop" -> "HusainiShop", for file names. */
export function fileSlug(s: string) {
  return s.replace(/[^A-Za-z0-9]+/g, "") || "Shop";
}

export function pdfFileName(shopName: string, kind: string, suffix: string) {
  const clean = suffix.replace(/[^A-Za-z0-9_\-]+/g, "-").replace(/^-+|-+$/g, "");
  return `${fileSlug(shopName)}_${kind}${clean ? "_" + clean : ""}.pdf`;
}
