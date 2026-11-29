"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { previewExcelImport, runExcelImport, type ExcelPreview, type ExcelImportResult } from "@/lib/excel-import-actions";
import { btnBrand, btnGhost, Notice, Card } from "./ui";
import { SearchSelect } from "./search-select";

const inr = (n: number) => "₹" + n.toLocaleString("en-IN", { maximumFractionDigits: 2 });

export function ExcelImportForm() {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [p, setP] = useState<ExcelPreview | null>(null);
  const [err, setErr] = useState<string>();
  const [res, setRes] = useState<ExcelImportResult | null>(null);
  const [acc, setAcc] = useState("");
  const [postSales, setPostSales] = useState(false);
  const [pending, start] = useTransition();

  const form = (f: File) => {
    const fd = new FormData();
    fd.set("file", f);
    return fd;
  };

  const onFile = (list: FileList | null) => {
    const f = list?.[0];
    if (!f) return;
    setErr(undefined);
    setRes(null);
    setP(null);
    start(async () => {
      const r = await previewExcelImport(form(f));
      if (r.error || !r.preview) return setErr(r.error ?? "Could not read the file");
      setFile(f);
      setP(r.preview);
      setAcc(r.preview.defaultAccountId ? String(r.preview.defaultAccountId) : "");
    });
  };

  const submit = () =>
    start(async () => {
      if (!file) return;
      setErr(undefined);
      const fd = form(file);
      fd.set("accountId", acc);
      fd.set("postSales", postSales ? "1" : "0");
      const r = await runExcelImport(fd);
      if (r.error) return setErr(r.error);
      setRes(r);
      setP(null);
      setFile(null);
      router.refresh();
    });

  const c = p?.counts;
  return (
    <div className="space-y-4">
      <Card>
        <label className="block">
          <span className="mb-1 block font-semibold">Choose the Excel file (.xlsx)</span>
          <span className="mb-2 block text-sm text-mute">Sheets read: Items, Parties, Purchases, Sales, Receipts, Payments and Expenses (any can be missing). Columns are found by their heading. Rows imported before are skipped.</span>
          <input type="file" accept=".xlsx" onChange={(e) => onFile(e.target.files)} className="block text-sm" disabled={pending} />
        </label>
        {pending && !p && <p className="mt-2 text-sm text-mute">Reading the file…</p>}
      </Card>
      {err && <Notice tone="bad">{err}</Notice>}
      {res?.ok && (
        <Notice>
          {res.ok}
          {!!res.skipped?.length && (
            <details className="mt-1">
              <summary className="cursor-pointer">{res.skipped.length} rows skipped</summary>
              <ul className="list-disc pl-5">{res.skipped.map((s, i) => <li key={i}>{s}</li>)}</ul>
            </details>
          )}
        </Notice>
      )}
      {p && c && (
        <>
          <Card>
            <h2 className="mb-2 font-semibold">What will be imported from {p.file}</h2>
            {p.range && <p className="text-sm text-mute">Dates {p.range.from} to {p.range.to}</p>}
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
              <li>{c.items} items ({c.newItems} new) in {c.groups} groups ({c.newGroups} new)</li>
              <li>{c.parties} customers and suppliers ({c.newParties} new)</li>
              <li>{c.purchases} purchases, {inr(c.purchaseTotal)}</li>
              <li>Sales day totals: {c.retail} retail {inr(c.retailTotal)}, {c.wholesale} wholesale {inr(c.wholesaleTotal)}</li>
              <li>{c.receipts} receipts {inr(c.receiptTotal)}, {c.payments} payments {inr(c.paymentTotal)}</li>
              <li>{c.expenses} expenses {inr(c.expenseTotal)}</li>
            </ul>
            {c.already > 0 && <p className="mt-2 text-sm text-mute">{c.already} of these rows were imported before and will be skipped.</p>}
            {p.closedUpTo && <p className="mt-2 text-sm text-mute">Days up to {p.closedUpTo} are closed: purchases dated on or before it will be skipped.</p>}
          </Card>
          {p.errors.length > 0 && (
            <Notice tone="bad">
              Fix these rows in the file and choose it again:
              <ul className="mt-1 list-disc pl-5">{p.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
            </Notice>
          )}
          <Card>
            <h2 className="mb-2 font-semibold">Cash or bank account</h2>
            <p className="mb-3 text-sm text-mute">Receipts, payments and expenses go to the account named in their Account column. Rows with no account, or one not in the portal, go to this account.</p>
            <div className="max-w-xs">
              <SearchSelect options={p.accounts} value={acc ? Number(acc) : ""} onChange={(id) => setAcc(id === "" ? "" : String(id))} placeholder="Choose…" ariaLabel="Default cash or bank account" />
            </div>
            <label className="mt-3 block text-sm">
              <input type="checkbox" checked={postSales} onChange={(e) => setPostSales(e.target.checked)} /> Also add the day sales totals to that account&apos;s balance (tick only if these totals are the money that reached it)
            </label>
          </Card>
          <div className="flex gap-2">
            <button type="button" className={btnBrand} disabled={pending || !acc || p.errors.length > 0} onClick={submit}>{pending ? "Importing…" : "Import"}</button>
            <button type="button" className={btnGhost} disabled={pending} onClick={() => setP(null)}>Cancel</button>
          </div>
        </>
      )}
    </div>
  );
}
