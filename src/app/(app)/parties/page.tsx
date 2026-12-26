import Link from "next/link";
import { partyBalances, partyTotalsOf } from "@/lib/ledger";
import { filterParties, parseShow, SHOW, ROLE_LABEL } from "@/lib/parties";
import { PageHead, LinkButton, Table, th, thR, Tag, Empty, Stat, Stats, inputCls, MList, MRow, btnPrimary, btnGhost } from "@/components/ui";
import { fmtMoney } from "@/lib/num";
import { getUser } from "@/lib/auth";
import { ExportPdfButton } from "@/components/export-pdf-button";
import { NetBadge } from "@/components/party-bits";

export default async function Parties({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const [all, user] = await Promise.all([partyBalances(), getUser()]);
  const show = parseShow(sp.show);
  const status = sp.status === "active" || sp.status === "inactive" ? sp.status : "";
  const rows = filterParties(all, { q: sp.q, show, status });
  const t = partyTotalsOf(all);
  const shownTotals = partyTotalsOf(rows);
  const qs = (extra: Record<string, string>) => "?" + new URLSearchParams({ ...(sp.q ? { q: sp.q } : {}), ...(status ? { status } : {}), ...extra }).toString();
  const pdfHref = "/api/pdf?" + new URLSearchParams({ doc: "parties", ...(show ? { show } : {}), ...(status ? { status } : {}), ...(sp.q ? { q: sp.q } : {}) }).toString();
  return (
    <>
      <PageHead
        title="Parties"
        sub="Customers and suppliers in one list. The same business can be both."
        actions={
          <>
            <Link href="/reports?tab=payrecord" className={btnGhost}>Who pays on time</Link>
            {user?.role === "OWNER" && <Link href="/parties/duplicates" className={`${btnGhost} hidden! md:inline-flex!`}>Possible duplicates</Link>}
            {user?.role === "OWNER" && <Link href="/parties/reconcile" className={`${btnGhost} hidden! md:inline-flex!`}>Check figures</Link>}
            <ExportPdfButton href={pdfHref} />
            <LinkButton href="/parties/new" kind="brand">+ Party</LinkButton>
          </>
        }
      />
      <Stats cols={3}>
        <Stat bare label="Receivable (In)" value={fmtMoney(t.receive)} tone="good" href={"/parties" + qs({ show: "receivable" })} />
        <Stat bare label="Payable (Out)" value={fmtMoney(t.pay)} tone="bad" href={"/parties" + qs({ show: "payable" })} />
        <Stat bare label={t.net.gte(0) ? "Net receivable" : "Net payable"} value={fmtMoney(t.net.abs())} />
      </Stats>

      <nav className="no-print mb-3 flex gap-1 overflow-x-auto text-[13px]" aria-label="Show">
        {Object.entries(SHOW).map(([k, l]) => (
          <Link key={k} href={"/parties" + qs(k ? { show: k } : {})} scroll={false} className={`whitespace-nowrap rounded-full border px-3 py-1.5 font-medium ${show === k ? "border-navy bg-tint text-navy" : "border-line bg-white text-mute hover:text-ink"}`}>
            {l}
          </Link>
        ))}
      </nav>
      <form className="no-print mb-4 flex flex-wrap items-end gap-2">
        {show && <input type="hidden" name="show" value={show} />}
        <label className="flex min-w-0 flex-1 flex-col text-[13px] text-mute sm:flex-none">
          Search
          <input name="q" defaultValue={sp.q} placeholder="Name, mobile, town" className={`${inputCls} mt-1 sm:w-64!`} />
        </label>
        <label className="flex flex-col text-[13px] text-mute">
          Status
          <select name="status" defaultValue={status} className={`${inputCls} mt-1 w-32!`}>
            <option value="">Any</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>
        </label>
        <button className={`${btnPrimary} min-h-11`}>Show</button>
      </form>

      {rows.length === 0 ? (
        <Empty>
          {all.length === 0 ? (
            <>No parties yet. <Link className="text-navy underline" href="/parties/new">Add your first party</Link>.</>
          ) : (
            "No parties match these filters."
          )}
        </Empty>
      ) : (
        <Table
          mobile={
            <MList>
              {rows.map((r) => (
                <MRow
                  key={r.party.id}
                  href={`/parties/${r.party.id}`}
                  title={r.party.name}
                  sub={
                    <>
                      {[r.party.phone, ROLE_LABEL[r.party.type], !r.party.active && "Inactive"].filter(Boolean).join(" · ")}
                      {(r.receive.gt(0) || r.pay.gt(0)) && (
                        <span className="block">
                          {r.receive.gt(0) && <span className="text-good">Receivable (In) {fmtMoney(r.receive)}</span>}
                          {r.receive.gt(0) && r.pay.gt(0) && " · "}
                          {r.pay.gt(0) && <span className="text-bad">Payable (Out) {fmtMoney(r.pay)}</span>}
                        </span>
                      )}
                    </>
                  }
                  amount={r.balance.isZero() ? "Settled" : fmtMoney(r.balance.abs())}
                  tone={r.balance.isZero() ? undefined : r.balance.gt(0) ? "good" : "bad"}
                  tag={r.balance.isZero() ? undefined : <span className="text-[11.5px] text-mute">{r.balance.gt(0) ? "Net receivable" : "Net payable"}</span>}
                />
              ))}
            </MList>
          }
          head={
            <tr>
              <th className={th}>Party</th>
              <th className={th}>Phone</th>
              <th className={thR}>Receivable (In)</th>
              <th className={thR}>Payable (Out)</th>
              <th className={thR}>Net balance</th>
              <th className={`${th} no-print`}></th>
            </tr>
          }
          foot={
            <tr>
              <td colSpan={2}>Total ({rows.length})</td>
              <td className="num text-right text-good">{fmtMoney(shownTotals.receive)}</td>
              <td className="num text-right text-bad">{fmtMoney(shownTotals.pay)}</td>
              <td className="num text-right"><NetBadge net={shownTotals.net} /></td>
              <td className="no-print"></td>
            </tr>
          }
        >
          {rows.map((r) => (
            <tr key={r.party.id}>
              <td>
                <Link className="font-medium text-navy" href={`/parties/${r.party.id}`}>{r.party.name}</Link>
                <span className="block text-[12px] text-mute">
                  {[ROLE_LABEL[r.party.type], r.party.category, r.party.town].filter(Boolean).join(" · ")}
                  {!r.party.active && <> <Tag tone="mute">Inactive</Tag></>}
                </span>
              </td>
              <td className="num whitespace-nowrap">{r.party.phone ?? r.party.whatsapp ?? "–"}</td>
              <td className="num text-right text-good">{r.receive.gt(0) ? fmtMoney(r.receive) : "–"}</td>
              <td className="num text-right text-bad">{r.pay.gt(0) ? fmtMoney(r.pay) : "–"}</td>
              <td className="num text-right"><NetBadge net={r.balance} /></td>
              <td className="no-print whitespace-nowrap text-right text-[13px]">
                <Link className="text-navy" href={`/money/new?type=RECEIPT&party=${r.party.id}`}>Receive</Link>
                <span className="text-line"> | </span>
                <Link className="text-navy" href={`/money/new?type=PAYMENT&party=${r.party.id}`}>Pay</Link>
                <span className="text-line"> | </span>
                <Link className="text-navy" href={`/parties/${r.party.id}#statement`}>Statement</Link>
              </td>
            </tr>
          ))}
        </Table>
      )}
      {user?.role === "OWNER" && (
        <div className="no-print mt-4 flex gap-4 text-sm md:hidden">
          <Link className="text-navy" href="/parties/duplicates">Possible duplicates</Link>
          <Link className="text-navy" href="/parties/reconcile">Check figures</Link>
        </div>
      )}
    </>
  );
}
