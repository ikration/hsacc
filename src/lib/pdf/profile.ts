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

export type ShopProfile = { shopName: string; logo: { bytes: Uint8Array; type: "png" | "jpg"; custom: boolean } | null } & Record<ProfileField, string>;

let defaultLogo: Promise<Uint8Array | null> | null = null;
/** The Husaini Shop logo that ships with the portal (public/logo.png). */
function bundledLogo() {
  defaultLogo ??= readFile(path.join(process.cwd(), "public/logo.png")).then(
    (b) => new Uint8Array(b),
    () => null,
  );
  return defaultLogo;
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

export async function getShopProfile(): Promise<ShopProfile> {
  const [text, logoUrl] = await Promise.all([getProfileText(), getLogoDataUrl()]);
  const custom = decodeLogo(logoUrl);
  let logo: ShopProfile["logo"] = custom ? { ...custom, custom: true } : null;
  if (!logo) {
    const b = await bundledLogo();
    const t = b && imageType(b);
    if (b && t) logo = { bytes: b, type: t, custom: false };
  }
  return { ...text, logo };
}

/** "Husaini Shop" -> "HusainiShop", for file names. */
export function fileSlug(s: string) {
  return s.replace(/[^A-Za-z0-9]+/g, "") || "Shop";
}

export function pdfFileName(shopName: string, kind: string, suffix: string) {
  const clean = suffix.replace(/[^A-Za-z0-9_\-]+/g, "-").replace(/^-+|-+$/g, "");
  return `${fileSlug(shopName)}_${kind}${clean ? "_" + clean : ""}.pdf`;
}
