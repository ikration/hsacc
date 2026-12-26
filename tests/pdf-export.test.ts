import { describe, it, expect, vi, beforeAll } from "vitest";

const currentUser = { id: 1, name: "Owner", username: "owner", role: "OWNER" as const };
vi.mock("@/lib/auth", () => ({
  requireUser: async () => currentUser,
  requireEditor: async () => {
    if (currentUser && (currentUser as { role: string }).role === "VIEWER") throw new Error("View-only access: you can look at everything and download PDFs, but not make changes.");
    return currentUser;
  },
  requireOwner: async () => currentUser,
  getUser: async () => currentUser,
  createSession: async () => {},
  destroySession: async () => {},
  verifyLogin: async () => null,
  hashPassword: async (p: string) => "hash:" + p,
}));
vi.mock("next/navigation", () => ({ redirect: () => { throw new Error("redirect"); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { readFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import { db } from "@/lib/db";
import * as A from "@/lib/actions";
import * as P from "@/lib/pdf/documents";
import { getShopProfile, pdfFileName } from "@/lib/pdf/profile";
import { rupeesInWords } from "@/lib/pdf/words";
import { BrandedPdf } from "@/lib/pdf/template";
import { D } from "@/lib/num";
import { resetDb } from "./reset";

const form = (o: Record<string, string | Blob>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};
const pages = async (b: Uint8Array) => (await PDFDocument.load(b)).getPageCount();

let saleId = 0, receiptId = 0, partyId = 0;

beforeAll(async () => {
  await resetDb();
  await db.user.create({ data: { id: 1, name: "Owner", username: "owner", passwordHash: "x", role: "OWNER" } });
  const cash = await db.account.create({ data: { name: "Cash", type: "CASH" } });
  const g = await db.productGroup.create({ data: { name: "Khaad" } });
  const party = await db.party.create({ data: { name: "Khozema Kirana", type: "CUSTOMER", town: "Dewas" } });
  partyId = party.id;
  const sale = await db.voucher.create({
    data: {
      number: "S-0001", type: "SALE", date: new Date("2026-11-28T00:00:00Z"), partyId, amount: 18450, paidAmount: 10000, channel: "WHOLESALE", createdById: 1,
      valueLines: { create: [{ groupId: g.id, narration: "Khaad maal", item: "Khaad med", qty: 25, unit: "dzn", rate: 420, sales: 10500, cost: 8900 }, { groupId: g.id, narration: "Net maal", sales: 7950, cost: 6000 }] },
      payments: { create: [{ accountId: cash.id, amount: 10000 }] },
    },
  });
  saleId = sale.id;
  receiptId = (await db.voucher.create({ data: { number: "R-0002", type: "RECEIPT", date: new Date("2026-11-29T00:00:00Z"), partyId, accountId: cash.id, amount: 5000, createdById: 1 } })).id;
});

describe("shop profile", () => {
  it("saves business details and uses them, with the default logo", async () => {
    const r = await A.saveShopProfile(undefined, form({ shopName: "Husaini Shop", shopAddress: "Main Road, Dewas", shopPhone: "98260 12345", shopWhatsapp: "98260 12345", shopEmail: "shop@example.com", shopWebsite: "", shopGst: "23ABCDE1234F1Z5", shopOther: "", shopFooter: "Goods once sold will not be taken back." }));
    expect(r?.error).toBeUndefined();
    const p = await getShopProfile();
    expect(p.shopAddress).toBe("Main Road, Dewas");
    expect(p.shopGst).toBe("23ABCDE1234F1Z5");
    expect(p.logo?.custom).toBe(false);
    expect(p.logo?.type).toBe("png");
  });

  it("rejects a bad email and a non-image logo", async () => {
    expect((await A.saveShopProfile(undefined, form({ shopName: "Husaini Shop", shopEmail: "nope" })))?.error).toMatch(/email/i);
    expect((await A.saveShopLogo(undefined, form({ logo: new File([new Uint8Array([1, 2, 3, 4])], "x.png") })))?.error).toMatch(/PNG or JPG/);
  });

  it("uploads, uses and removes a logo", async () => {
    const png = await readFile("public/logo.png");
    expect((await A.saveShopLogo(undefined, form({ logo: new File([png], "logo.png", { type: "image/png" }) })))?.ok).toBeTruthy();
    expect((await getShopProfile()).logo?.custom).toBe(true);
    expect((await A.saveShopLogo(undefined, form({ remove: "1" })))?.ok).toBeTruthy();
    expect((await getShopProfile()).logo?.custom).toBe(false);
  });
});

describe("payment details (bank details and QR on sales invoices)", () => {
  it("starts with the shop's bank details and PhonePe QR, both shown", async () => {
    const pay = (await getShopProfile()).payment;
    expect(pay.bank).toEqual({ holder: "Qutub Khan Mahidpurwala", account: "68150100007051", bank: "Bank Of Baroda", ifsc: "BARB0VJUJJA" });
    expect(pay.qr?.custom).toBe(false);
    expect(pay.qr?.name).toBe("QUTUB KHAN MAHIDPUR WALA");
  });

  it("saves edits exactly as typed and switches each part on or off on its own", async () => {
    const all = { bankHolder: " A. Holder ", bankAccount: "000123", bankName: "Some Bank", bankIfsc: "abcd0123456", payQrName: "Shop UPI" };
    expect((await A.savePaymentDetails(undefined, form({ ...all, bankShow: "on" })))?.ok).toBeTruthy();
    let pay = (await getShopProfile()).payment;
    expect(pay.bank).toEqual({ holder: "A. Holder", account: "000123", bank: "Some Bank", ifsc: "abcd0123456" });
    expect(pay.qr).toBeNull();
    expect(await pages((await P.voucherPdf(saleId)).bytes)).toBe(1);
    expect((await A.savePaymentDetails(undefined, form({ ...all, qrShow: "on" })))?.ok).toBeTruthy();
    pay = (await getShopProfile()).payment;
    expect(pay.bank).toBeNull();
    expect(pay.qr?.name).toBe("Shop UPI");
    expect(await pages((await P.voucherPdf(saleId)).bytes)).toBe(1);
    expect((await A.savePaymentDetails(undefined, form({ ...all })))?.ok).toBeTruthy();
    expect((await getShopProfile()).payment).toEqual({ bank: null, qr: null });
    expect(await pages((await P.voucherPdf(saleId)).bytes)).toBe(1);
  });

  it("uploads a QR, rejects non-images and can go back to the shop's QR", async () => {
    const base = { bankHolder: "Qutub Khan Mahidpurwala", bankAccount: "68150100007051", bankName: "Bank Of Baroda", bankIfsc: "BARB0VJUJJA", payQrName: "QUTUB KHAN MAHIDPUR WALA", bankShow: "on", qrShow: "on" };
    expect((await A.savePaymentDetails(undefined, form({ ...base, qr: new File([new Uint8Array([1, 2, 3])], "x.png") })))?.error).toMatch(/PNG or JPG/);
    const png = await readFile("public/logo.png");
    expect((await A.savePaymentDetails(undefined, form({ ...base, qr: new File([png], "qr.png", { type: "image/png" }) })))?.ok).toBeTruthy();
    expect((await getShopProfile()).payment.qr?.custom).toBe(true);
    expect(await pages((await P.voucherPdf(saleId)).bytes)).toBe(1);
    expect((await A.savePaymentDetails(undefined, form({ op: "reset-qr" })))?.ok).toBeTruthy();
    expect((await getShopProfile()).payment.qr?.custom).toBe(false);
  });
});

describe("PDF exports", () => {
  it("makes a sales invoice and a receipt voucher with proper file names", async () => {
    const inv = await P.voucherPdf(saleId);
    expect(inv.filename).toBe("HusainiShop_SalesInvoice_S-0001.pdf");
    expect(await pages(inv.bytes)).toBe(1);
    const rv = await P.voucherPdf(receiptId);
    expect(rv.filename).toBe("HusainiShop_ReceiptVoucher_R-0002.pdf");
    await expect(P.voucherPdf(999999)).rejects.toBeInstanceOf(P.NotFound);
  });

  it("makes list, ledger and report PDFs with the filters", async () => {
    const s = await P.salesListPdf({ from: "2026-11-01", to: "2026-11-30", channel: "WHOLESALE" });
    expect(s.filename).toBe("HusainiShop_Sales_2026-11.pdf");
    expect((await P.moneyListPdf({ from: "2026-11-29", to: "2026-11-29", dir: "in" })).filename).toBe("HusainiShop_Receipts_2026-11-29.pdf");
    expect((await P.statementPdf(partyId)).filename).toBe("HusainiShop_PartyStatement_Khozema-Kirana.pdf");
    expect((await P.partiesPdf({ type: "CUSTOMER", due: "1" })).filename).toMatch(/^HusainiShop_Receivables_/);
    for (const report of ["groups", "register", "customers", "daily", "wholesalepay", "monthly", "products", "stock", "outstanding", "expenses"]) {
      const r = await P.reportPdf({ report, from: "2026-11-01", to: "2026-11-29" });
      expect(await pages(r.bytes)).toBeGreaterThan(0);
    }
    for (const r of [await P.purchasesListPdf({}), await P.expensesListPdf({}), await P.stockPdf({}), await P.accountsPdf()]) expect(await pages(r.bytes)).toBeGreaterThan(0);
  });

  it("flows a long table over several pages", async () => {
    const pdf = await BrandedPdf.create(await getShopProfile(), { title: "Test Report" });
    pdf.table([{ label: "Name", w: 200 }, { label: "Amount", w: 80, align: "right" }], Array.from({ length: 120 }, (_, i) => [`Row ${i} with a fairly long description that wraps`, "₹1,00,000.00"]));
    expect(await pages(await pdf.save())).toBeGreaterThan(2);
  });

  it("writes amounts in Indian words and names files", () => {
    expect(rupeesInWords(D("18450"))).toBe("Rupees Eighteen Thousand Four Hundred Fifty Only");
    expect(rupeesInWords(D("12500000.5"))).toBe("Rupees One Crore Twenty Five Lakh and Fifty Paise Only");
    expect(pdfFileName("Husaini Shop", "PaymentVoucher", "PV-001")).toBe("HusainiShop_PaymentVoucher_PV-001.pdf");
    expect(P.rangeSuffix("2026-11-01", "2026-11-30")).toBe("2026-11");
    expect(P.rangeSuffix("2026-11-03", "2026-11-09")).toBe("2026-11-03_to_2026-11-09");
  });
});
