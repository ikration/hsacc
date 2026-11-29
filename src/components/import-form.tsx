"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { unzipSync, strFromU8 } from "fflate";
import { previewImport, runImport, type Preview, type ImportResult } from "@/lib/import-actions";
import { btnBrand, btnGhost, inputCls, Notice, Table, th, thR, Card } from "./ui";
import { SearchSelect } from "./search-select";

type FileText = { name: string; text: string };
const inr = (n: number) => "₹" + n.toLocaleString("en-IN", { maximumFractionDigits: 2 });

async function readFiles(list: FileList): Promise<FileText[]> {
  const out: FileText[] = [];
  for (const f of Array.from(list)) {
    if (f.name.toLowerCase().endsWith(".zip")) {
      const entries = unzipSync(new Uint8Array(await f.arrayBuffer()), { filter: (e) => e.name.toLowerCase().endsWith(".txt") });
      for (const [name, data] of Object.entries(entries)) out.push({ name: name.split("/").pop() || name, text: strFromU8(data) });
    } else if (f.name.toLowerCase().endsWith(".txt")) {
      out.push({ name: f.name, text: await f.text() });
    }
  }
  return out;
}

export function ImportForm() {
  const router = useRouter();
  const [files, setFiles] = useState<FileText[]>([]);
  const [p, setP] = useState<Preview | null>(null);
  const [err, setErr] = useState<string>();
  const [res, setRes] = useState<ImportResult | null>(null);
  const [items, setItems] = useState<Record<string, { name: string; group: string; unit: string }>>({});
  const [parties, setParties] = useState<Record<string, string>>({});
  const [moneyAcc, setMoneyAcc] = useState("");
  const [retailAcc, setRetailAcc] = useState("");
  const [wholesaleAcc, setWholesaleAcc] = useState("");
  const [inc, setInc] = useState({ purchases: true, sales: true, money: true });
  const [pending, start] = useTransition();

  const onFiles = (list: FileList | null) => {
    if (!list?.length) return;
    setErr(undefined);
    setRes(null);
    setP(null);
    start(async () => {
      try {
        const fs = await readFiles(list);
        if (!fs.length) return setErr("No WhatsApp chat (.txt) found. Choose the exported .zip or .txt files.");
        setFiles(fs);
        const r = await previewImport({ files: fs });
        if (r.error || !r.preview) return setErr(r.error ?? "Could not read the files");
        const pv = r.preview;
        setP(pv);
        setItems(Object.fromEntries(pv.items.map((i) => [i.chatName, { name: i.name, group: i.group, unit: i.unit }])));
        setParties(Object.fromEntries(pv.parties.map((x) => [x.detected, x.name])));
        setMoneyAcc(String(pv.accounts.find((a) => a.type === "CASH")?.id ?? pv.accounts[0]?.id ?? ""));
      } catch (e) {
        setErr(e instanceof Error ? e.message : "Could not read the files");
      }
    });
  };

  const submit = () =>
    start(async () => {
      setErr(undefined);
      const r = await runImport({ files, items, parties, moneyAccountId: moneyAcc, retailAccountId: retailAcc || null, wholesaleAccountId: wholesaleAcc || null, include: inc });
      if (r.error) return setErr(r.error);
      setRes(r);
      setP(null);
      setFiles([]);
      router.refresh();
    });

  const accSelect = (v: string, set: (s: string) => void, allowNone: boolean) => (
    <SearchSelect
      options={p?.accounts ?? []}
      value={v ? Number(v) : ""}
      onChange={(id) => set(id === "" ? "" : String(id))}
      emptyLabel={allowNone ? "Don't post to cash/bank" : undefined}
      placeholder={allowNone ? "Don't post to cash/bank" : "Choose…"}
      ariaLabel="Cash or bank account"
    />
  );

  return (
    <div className="space-y-4">
      <Card>
        <label className="block">
          <span className="mb-1 block font-semibold">1. Choose the exported chats</span>
          <span className="mb-2 block text-sm text-mute">In WhatsApp: open the chat → ⋮ → More → Export chat → Without media. Pick the .zip (or .txt) files of the Purchase, Sales and Receipts &amp; Payments chats. You can pick several at once.</span>
          <input type="file" multiple accept=".zip,.txt" onChange={(e) => onFiles(e.target.files)} className="block text-sm" disabled={pending} />
        </label>
        {pending && !p && <p className="mt-2 text-sm text-mute">Reading chats…</p>}
      </Card>
      {err && <Notice tone="bad">{err}</Notice>}
      {res?.ok && (
        <Notice>
          {res.ok}
          {!!res.skipped?.length && (
            <details className="mt-1">
              <summary className="cursor-pointer">{res.skipped.length} messages skipped</summary>
              <ul className="list-disc pl-5">{res.skipped.map((s, i) => <li key={i}>{s}</li>)}</ul>
            </details>
          )}
        </Notice>
      )}
      {p && (
        <>
          <Card>
            <h2 className="mb-2 font-semibold">2. What was found</h2>
            <p className="text-sm">Chats: {p.chats.join(", ")}{p.range ? ` · ${p.range.from} to ${p.range.to}` : ""}</p>
            <ul className="mt-2 space-y-1 text-sm">
              <li><label><input type="checkbox" checked={inc.purchases} onChange={(e) => setInc({ ...inc, purchases: e.target.checked })} /> {p.counts.purchases} purchases, {inr(p.counts.purchaseTotal)}</label></li>
              <li><label><input type="checkbox" checked={inc.sales} onChange={(e) => setInc({ ...inc, sales: e.target.checked })} /> Sales day totals for {p.counts.salesDays} days: retail {inr(p.counts.retail)}, wholesale {inr(p.counts.wholesale)} (no item details in the chat)</label></li>
              <li><label><input type="checkbox" checked={inc.money} onChange={(e) => setInc({ ...inc, money: e.target.checked })} /> {p.counts.receipts} receipts {inr(p.counts.receiptTotal)} and {p.counts.payments} payments {inr(p.counts.paymentTotal)}</label></li>
            </ul>
            {p.counts.already > 0 && <p className="mt-2 text-sm text-mute">{p.counts.already} of these were imported before and will be skipped.</p>}
          </Card>

          {(p.flags.length > 0 || p.info.length > 0) && (
            <Card>
              <h2 className="mb-2 font-semibold">Unclear messages (not imported, please enter by hand if needed)</h2>
              <ul className="list-disc space-y-1 pl-5 text-sm">
                {p.flags.map((f, i) => <li key={i}><b>{f.chat}</b>, {f.at}: {f.reason}. <span className="text-mute">“{f.text}”</span></li>)}
              </ul>
              {p.info.length > 0 && (
                <>
                  <h3 className="mt-3 mb-1 text-sm font-semibold">Notes</h3>
                  <ul className="list-disc space-y-1 pl-5 text-sm text-mute">{p.info.map((s, i) => <li key={i}>{s}</li>)}</ul>
                </>
              )}
            </Card>
          )}

          {inc.purchases && p.items.length > 0 && (
            <div>
              <h2 className="mb-1 font-semibold">3. Items in the purchase chat</h2>
              <p className="mb-2 text-sm text-mute">Check the name, group and unit. Items you already have are matched by name.</p>
              <datalist id="imp-groups">{p.groups.map((g) => <option key={g} value={g} />)}</datalist>
              <Table head={<tr><th className={th}>In chat</th><th className={th}>Save as</th><th className={th}>Group</th><th className={th}>Unit</th><th className={thR}>Bills</th><th className={thR}>Total</th></tr>}>
                {p.items.map((i) => {
                  const v = items[i.chatName];
                  const set = (k: "name" | "group" | "unit", val: string) => setItems({ ...items, [i.chatName]: { ...v, [k]: val } });
                  return (
                    <tr key={i.chatName}>
                      <td>{i.chatName}{i.existing && <span className="ml-1 text-xs text-good">(existing)</span>}</td>
                      <td><input value={v?.name ?? ""} onChange={(e) => set("name", e.target.value)} className={`${inputCls} min-h-9! w-44!`} /></td>
                      <td><input list="imp-groups" value={v?.group ?? ""} onChange={(e) => set("group", e.target.value)} placeholder="Required" className={`${inputCls} min-h-9! w-36!`} /></td>
                      <td><input value={v?.unit ?? ""} onChange={(e) => set("unit", e.target.value)} className={`${inputCls} min-h-9! w-20!`} /></td>
                      <td className="num text-right">{i.count}</td>
                      <td className="num text-right">{inr(i.total)}</td>
                    </tr>
                  );
                })}
              </Table>
            </div>
          )}

          {inc.money && p.parties.length > 0 && (
            <div>
              <h2 className="mb-1 font-semibold">4. Customers and suppliers</h2>
              <p className="mb-2 text-sm text-mute">Names that look like the same person are suggested as one. Change “Save as” to merge or split them.</p>
              <Table head={<tr><th className={th}>In chat</th><th className={th}>Type</th><th className={th}>Save as</th><th className={thR}>Entries</th><th className={thR}>Total</th></tr>}>
                {p.parties.map((x) => (
                  <tr key={x.detected}>
                    <td>{x.detected}</td>
                    <td>{x.type === "CUSTOMER" ? "Customer" : "Supplier"}</td>
                    <td><input value={parties[x.detected] ?? ""} onChange={(e) => setParties({ ...parties, [x.detected]: e.target.value })} className={`${inputCls} min-h-9! w-52!`} />{x.existing && <span className="ml-1 text-xs text-good">existing</span>}</td>
                    <td className="num text-right">{x.count}</td>
                    <td className="num text-right">{inr(x.total)}</td>
                  </tr>
                ))}
              </Table>
            </div>
          )}

          <Card>
            <h2 className="mb-2 font-semibold">5. Where did the money go?</h2>
            <p className="mb-3 text-sm text-mute">The chats don&apos;t say cash or bank. Choose one account for receipts and payments. Day sales are not posted to cash/bank unless you choose an account (pick one only if the chat totals are what reached that account).</p>
            <div className="grid gap-3 sm:grid-cols-3">
              {inc.money && <label className="block text-sm"><span className="mb-1 block text-mute">Receipts &amp; payments</span>{accSelect(moneyAcc, setMoneyAcc, false)}</label>}
              {inc.sales && <label className="block text-sm"><span className="mb-1 block text-mute">Retail day sales</span>{accSelect(retailAcc, setRetailAcc, true)}</label>}
              {inc.sales && <label className="block text-sm"><span className="mb-1 block text-mute">Wholesale day sales</span>{accSelect(wholesaleAcc, setWholesaleAcc, true)}</label>}
            </div>
          </Card>

          <div className="flex gap-2">
            <button type="button" className={btnBrand} disabled={pending || (!inc.purchases && !inc.sales && !inc.money)} onClick={submit}>{pending ? "Importing…" : "Import"}</button>
            <button type="button" className={btnGhost} disabled={pending} onClick={() => setP(null)}>Cancel</button>
          </div>
        </>
      )}
    </div>
  );
}
