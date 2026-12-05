import Link from "next/link";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { getSettings } from "@/lib/settings";
import { PageHead, Card } from "@/components/ui";
import { ShopForm, AccountForm, CategoryForm, UserForm } from "@/components/settings-forms";
import { ShopProfileForm, ShopLogoForm, PaymentDetailsForm } from "@/components/shop-profile-form";
import { getProfileText, getLogoDataUrl, getPaymentSettings } from "@/lib/pdf/profile";
import { D } from "@/lib/num";

export default async function Settings() {
  const me = await getUser();
  if (me?.role !== "OWNER") redirect("/");
  const [s, accounts, cats, users, profile, logo, pay] = await Promise.all([getSettings(), db.account.findMany({ orderBy: { id: "asc" } }), db.expenseCategory.findMany({ orderBy: { name: "asc" } }), db.user.findMany({ orderBy: { id: "asc" } }), getProfileText(), getLogoDataUrl(), getPaymentSettings()]);
  return (
    <>
      <PageHead title="Settings" />
      <div className="space-y-4">
        <Card>
          <h2 className="mb-1 font-semibold">Shop Profile / Business Details</h2>
          <p className="mb-3 text-sm text-mute">Shown in the header of every PDF (invoices, vouchers, statements and reports). Changes apply to every PDF made after saving.</p>
          <ShopProfileForm p={profile} />
          <h3 className="mt-5 mb-2 font-semibold">Shop logo</h3>
          <ShopLogoForm logo={logo} />
        </Card>
        <Card>
          <h2 className="mb-1 font-semibold">Payment Details (bank details &amp; payment QR)</h2>
          <p className="mb-3 text-sm text-mute">Printed in a &ldquo;Payment details&rdquo; section near the bottom of every sales invoice PDF. Switch the bank details and the QR on or off separately.</p>
          <PaymentDetailsForm p={{ bankHolder: pay.bankHolder, bankAccount: pay.bankAccount, bankName: pay.bankName, bankIfsc: pay.bankIfsc, payQrName: pay.payQrName, bankShow: pay.bankShow, qrShow: pay.qrShow, customQr: !!pay.qrImage }} />
        </Card>
        <Card><h2 className="mb-3 font-semibold">Shop</h2><ShopForm s={s} /></Card>
        <Card>
          <h2 className="mb-1 font-semibold">Cash, bank and UPI accounts</h2>
          <p className="mb-3 text-sm text-mute">Opening balance = money in that account on your go-live date.</p>
          <div className="space-y-3">{accounts.map((a) => <AccountForm key={a.id} a={{ id: a.id, name: a.name, type: a.type, opening: D(a.openingBalance).toString(), active: a.active }} />)}<AccountForm /></div>
        </Card>
        <Card>
          <h2 className="mb-1 font-semibold">Users</h2>
          <p className="mb-3 text-sm text-mute"><b>Admin</b> (owner): full access, including cancelling entries, reopening days, opening stock, settings and users. <b>Editor</b> (staff): enters and edits sales, purchases, payments, receipts, expenses and parties, and closes days. <b>Viewer</b>: read only. Sees the dashboard, every list, report and statement and downloads PDFs, but can&apos;t add, edit or delete anything (also refused by the server and the app).</p>
          <div className="space-y-3">{users.map((u) => <UserForm key={u.id} u={{ id: u.id, name: u.name, username: u.username, role: u.role, active: u.active }} />)}<UserForm /></div>
        </Card>
        <Card>
          <h2 className="mb-2 font-semibold">Expense categories</h2>
          <p className="mb-3 text-sm">{cats.map((c) => c.name).join(" · ") || "None yet"}</p>
          <CategoryForm />
        </Card>
        <Card>
          <h2 className="mb-2 font-semibold">Go-live checklist</h2>
          <ol className="list-decimal space-y-1 pl-5 text-sm">
            <li>Add accounts above with their opening balances.</li>
            <li>Add <Link className="text-navy underline" href="/stock/products/new">products</Link> (with groups like Khaad, Net, Bags).</li>
            <li>Add <Link className="text-navy underline" href="/parties/new">customers and suppliers</Link> with their opening Receivable (In) / Payable (Out).</li>
            <li>Enter <Link className="text-navy underline" href="/stock/adjust/new?type=OPENING_STOCK">opening stock</Link> (qty and value) dated the day before go-live.</li>
            <li>From go-live day: purchases during the day, daily closing every evening.</li>
          </ol>
        </Card>
      </div>
    </>
  );
}
