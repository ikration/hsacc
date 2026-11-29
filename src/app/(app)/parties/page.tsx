import Link from "next/link";
import { partyBalances } from "@/lib/ledger";
import { PageHead, LinkButton, Table, th, thR, Tag, Empty, Stat, inputCls, statsRow, MList, MRow, btnPrimary } from "@/components/ui";
import { fmtMoney, D } from "@/lib/num";
import { fmtDate } from "@/lib/dates";
import { ExportPdfButton } from "@/components/export-pdf-button";

export default async function Parties({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const all = await partyBalances();
  const q = sp.q?.toLowerCase().trim();
  const type = sp.type ?? "";
  const rows = all.filter((r) => (!q || r.party.name.toLowerCase().includes(q) || (r.party.town ?? "").toLowerCase().includes(q)) && (!type || r.party.type === type || r.party.type === "BOTH") && (sp.due !== "1" || !r.balance.isZero()));
  const receivable = all.filter((r) => r.balance.gt(0) && r.party.type !== "SUPPLIER").reduce((a, r) => a.plus(r.balance), D(0));
  const payable = all.filter((r) => r.balance.lt(0)).reduce((a, r) => a.plus(r.balance.neg()), D(0));
  const advances = all.filter((r) => r.balance.gt(0) && r.party.type === "SUPPLIER").reduce((a, r) => a.plus(r.balance), D(0));
  return (
    <>
      <PageHead
        title={type === "CUSTOMER" ? "Customer accounts" : type === "SUPPLIER" ? "Supplier accounts" : "Customers & Suppliers"}
        actions={<><ExportPdfButton href={"/api/pdf?" + new URLSearchParams({ doc: "parties", ...(type ? { type } : {}), ...(sp.due === "1" ? { due: "1" } : {}), ...(sp.q ? { q: sp.q } : {}) }).toString()} label={sp.due === "1" && type === "CUSTOMER" ? "Receivables PDF" : sp.due === "1" && type === "SUPPLIER" ? "Payables PDF" : "Export PDF"} /><LinkButton href={`/parties/new${type ? `?type=${type}` : ""}`} kind="brand">{type === "CUSTOMER" ? "+ Customer" : type === "SUPPLIER" ? "+ Supplier" : "+ Party"}</LinkButton></>}
      />
      <div className={statsRow(3)}>
        {type !== "SUPPLIER" && <Stat label="Customers owe us" value={fmtMoney(receivable)} tone="good" />}
        {type !== "CUSTOMER" && <Stat label="We owe suppliers" value={fmtMoney(payable)} tone="bad" />}
        {type !== "CUSTOMER" && <Stat label="Advances given to suppliers" value={fmtMoney(advances)} />}
      </div>
      <form className="no-print mb-4 grid grid-cols-2 items-end gap-2 sm:flex sm:flex-wrap">
        {sp.fixed ? <input type="hidden" name="type" value={type} /> : <label className="flex flex-col text-[13px] text-mute">Show<select name="type" defaultValue={type} className={`${inputCls} mt-1 sm:w-40!`}><option value="">All</option><option value="CUSTOMER">Customers</option><option value="SUPPLIER">Suppliers</option></select></label>}
        <label className="flex flex-col text-[13px] text-mute">Balance<select name="due" defaultValue={sp.due ?? ""} className={`${inputCls} mt-1 sm:w-40!`}><option value="">Any</option><option value="1">Not zero</option></select></label>
        <label className="col-span-2 flex flex-col text-[13px] text-mute sm:col-span-1">Search<input name="q" defaultValue={sp.q} placeholder="Name or town" className={`${inputCls} mt-1 sm:w-48!`} /></label>
        <button className={`${btnPrimary} col-span-2 min-h-11`}>Show</button>
      </form>
      {rows.length === 0 ? <Empty>No records available yet. <Link className="text-navy underline" href={`/parties/new${type ? `?type=${type}` : ""}`}>Add your first {type === "SUPPLIER" ? "supplier" : type === "CUSTOMER" ? "customer" : "customer or supplier"}</Link>.</Empty> : (
        <Table
          mobile={
            <MList>
              {rows.map((r) => (
                <MRow
                  key={r.party.id}
                  href={`/parties/${r.party.id}`}
                  title={r.party.name}
                  sub={[r.party.type === "CUSTOMER" ? "Customer" : r.party.type === "SUPPLIER" ? "Supplier" : "Both", r.party.town, !r.party.active && "Inactive"].filter(Boolean).join(" · ")}
                  amount={r.balance.isZero() ? "All clear" : r.balance.gt(0) ? fmtMoney(r.balance) : fmtMoney(r.balance.neg())}
                  tone={r.balance.isZero() ? undefined : r.balance.gt(0) ? "good" : "bad"}
                  tag={r.balance.isZero() ? undefined : <span className="text-[11.5px] text-mute">{r.balance.gt(0) ? (r.party.type === "SUPPLIER" ? "Advance" : "To receive") : "To pay"}</span>}
                />
              ))}
            </MList>
          }
          head={<tr><th className={th}>Name</th><th className={th}>Type</th><th className={th}>Town</th><th className={th}>Last activity</th><th className={thR}>Balance</th></tr>}>
          {rows.map((r) => (
            <tr key={r.party.id}>
              <td><Link className="font-medium text-navy" href={`/parties/${r.party.id}`}>{r.party.name}</Link>{!r.party.active && <> <Tag tone="mute">Inactive</Tag></>}</td>
              <td>{r.party.type === "CUSTOMER" ? "Customer" : r.party.type === "SUPPLIER" ? "Supplier" : "Both"}</td>
              <td>{r.party.town}</td>
              <td className="num">{r.lastActivity ? fmtDate(r.lastActivity) : "–"}</td>
              <td className="num text-right">{r.balance.isZero() ? <Tag tone="good">All clear</Tag> : r.balance.gt(0) ? <span className="text-good">{r.party.type === "SUPPLIER" ? "Advance " : "Owes "}{fmtMoney(r.balance)}</span> : <span className="text-bad">We owe {fmtMoney(r.balance.neg())}</span>}</td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}
