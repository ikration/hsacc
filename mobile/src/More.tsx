import { useEffect, useRef, useState } from "react";
import { canEdit, ROLE_TEXT, type Me } from "./api";
import { API_URL } from "./api";
import type { Go } from "./Home";
import { Icon, type IconName } from "./icons";
import { Fold, useUi } from "./ui";
import { PartyList } from "./Parties";
import { PayRecordView } from "./PayRecord";
import { Reports } from "./Reports";
import { Inventory } from "./Inventory";
import { DailySales } from "./DailySales";

declare const __APP_VERSION__: string;

// Pages that live in the web portal; tapping opens them in the phone's browser
const PORTAL: { path: string; label: string; icon: IconName }[] = [
  { path: "/stock", label: "Stock (portal)", icon: "stock" },
  { path: "/reports", label: "All reports (portal)", icon: "reports" },
  { path: "/accounts", label: "Cash & Bank", icon: "bank" },
  { path: "/expenses", label: "Expenses", icon: "expense" },
];

/** More: receipts, payments, Parties with statements, the portal's other pages, the signed-in user and log out. */
export function More({ me, onLogout, go, active, reportsSignal = 0, partiesSignal = 0, resetSignal = 0 }: { me: Me; onLogout: () => void; go: Go; active: boolean; reportsSignal?: number; partiesSignal?: number; resetSignal?: number }) {
  const ui = useUi();
  const [parties, setParties] = useState(false);
  const [reports, setReports] = useState(false);
  const [stock, setStock] = useState(false);
  const [dateWise, setDateWise] = useState(false);
  const [payRecord, setPayRecord] = useState(false);
  // "Reports & PDFs" on Home opens the reports screen straight away
  const seen = useRef(reportsSignal);
  useEffect(() => {
    if (reportsSignal === seen.current) return;
    seen.current = reportsSignal;
    setParties(false);
    setReports(true);
  }, [reportsSignal]);
  // "Parties" on Home opens the parties list
  const seenParties = useRef(partiesSignal);
  useEffect(() => {
    if (partiesSignal === seenParties.current) return;
    seenParties.current = partiesSignal;
    setReports(false);
    setParties(true);
  }, [partiesSignal]);
  // back to the main More menu (fresh launch, or More tapped again)
  const seenReset = useRef(resetSignal);
  useEffect(() => {
    if (resetSignal === seenReset.current) return;
    seenReset.current = resetSignal;
    setParties(false);
    setReports(false);
    setStock(false);
    setDateWise(false);
    setPayRecord(false);
    scrollRef.current?.scrollTo({ top: 0 });
  }, [resetSignal]);
  const scrollRef = useRef<HTMLDivElement>(null);
  return (
    <>
    <div className="screen">
      <header className="bar">
        <h1>More</h1>
      </header>
      <div className="scroll" ref={scrollRef}>
        <div className="who">
          <span className="avatar">{me.user.name.slice(0, 1).toUpperCase()}</span>
          <div style={{ minWidth: 0 }}>
            <b>{me.user.name}</b>
            <small>
              {ROLE_TEXT[me.user.role] ?? me.user.role} · {me.user.username} · {me.shopName}
            </small>
          </div>
        </div>

        <div className="cap">Entries &amp; accounts</div>
        <ul className="menu">
          <li>
            <button type="button" onClick={() => go("receipt")}>
              <Icon name="receipt" />
              <span className="grow">Receipts</span>
              <Icon name="chevron" size={16} />
            </button>
          </li>
          <li>
            <button type="button" onClick={() => go("payment")}>
              <Icon name="payments" />
              <span className="grow">Payments</span>
              <Icon name="chevron" size={16} />
            </button>
          </li>
          <li>
            <button type="button" onClick={() => setParties(true)}>
              <Icon name="customers" />
              <span className="grow">Parties</span>
              <small className="menu-sub">Receivable (In) · Payable (Out) · Statements</small>
              <Icon name="chevron" size={16} />
            </button>
          </li>
        </ul>

        <div className="cap">Stock</div>
        <ul className="menu">
          <li>
            <button type="button" onClick={() => setStock(true)}>
              <Icon name="stock" />
              <span className="grow">Inventory</span>
              <small className="menu-sub">Stock in hand · Low stock · Search</small>
              <Icon name="chevron" size={16} />
            </button>
          </li>
        </ul>

        <div className="cap">Reports</div>
        <ul className="menu">
          <li>
            <button type="button" onClick={() => setDateWise(true)}>
              <Icon name="calendar" />
              <span className="grow">Date-wise sales</span>
              <small className="menu-sub">Retail · Wholesale · Profit %</small>
              <Icon name="chevron" size={16} />
            </button>
          </li>
          <li>
            <button type="button" onClick={() => setPayRecord(true)}>
              <Icon name="history" />
              <span className="grow">Who pays on time</span>
              <small className="menu-sub">Payment record of credit parties</small>
              <Icon name="chevron" size={16} />
            </button>
          </li>
          <li>
            <button type="button" onClick={() => setReports(true)}>
              <Icon name="reports" />
              <span className="grow">Reports &amp; PDFs</span>
              <small className="menu-sub">Monthly sales · Download PDFs</small>
              <Icon name="chevron" size={16} />
            </button>
          </li>
        </ul>

        {/* pages that open in the web portal: folded, the names are on the header */}
        <Fold id="more-portal" title="Web portal" tone="bg-brand" icon={<Icon name="external" />} summary={`${PORTAL.length} pages`}>
          <ul className="menu flat">
            {PORTAL.map((p) => (
              <li key={p.path}>
                <a href={API_URL + p.path}>
                  <Icon name={p.icon} />
                  <span className="grow">{p.label}</span>
                  <Icon name="external" size={16} />
                </a>
              </li>
            ))}
          </ul>
        </Fold>

        <div className="cap">Account</div>
        <ul className="menu">
          <li>
            <button
              type="button"
              onClick={async () => {
                if (await ui.confirm({ title: "Log out?", text: "You will need your username and password to log in again.", ok: "Log out", danger: true })) onLogout();
              }}
            >
              <span className="danger" style={{ display: "contents" }}>
                <Icon name="logout" />
                <span className="grow">Log out</span>
              </span>
            </button>
          </li>
        </ul>
        <div className="foot-note">
          Husaini Shop app {__APP_VERSION__} · {API_URL.replace(/^https?:\/\//, "")}
        </div>
      </div>
    </div>
    {parties && <PartyList active={active} onClose={() => setParties(false)} onMoney={canEdit(me) ? (k, p) => go(k === "RECEIPT" ? "receipt" : "payment", p) : undefined} />}
    {stock && <Inventory active={active} onClose={() => setStock(false)} />}
    {dateWise && <DailySales active={active} onClose={() => setDateWise(false)} />}
    {payRecord && <PayRecordView active={active} onClose={() => setPayRecord(false)} onMoney={canEdit(me) ? (k, p) => go(k === "RECEIPT" ? "receipt" : "payment", p) : undefined} />}
    {reports && <Reports active={active} onClose={() => setReports(false)} />}
    </>
  );
}
