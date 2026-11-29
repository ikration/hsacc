import type { Account } from "./api";

/** Cash / bank / UPI accounts from the portal, as big tap targets. */
export function AccountChips({ accounts, value, onChange }: { accounts: Account[]; value: number | null; onChange: (id: number) => void }) {
  if (!accounts.length) return <div className="hint">No cash or bank accounts yet. Add them in the portal (Cash &amp; Bank).</div>;
  return (
    <div className="chips" role="radiogroup">
      {accounts.map((a) => (
        <button type="button" role="radio" aria-checked={value === a.id} key={a.id} className={"pay-chip" + (value === a.id ? " on" : "")} onClick={() => onChange(a.id)}>
          {a.name}
          <small>{a.type === "CASH" ? "Cash" : a.type === "UPI" ? "UPI" : "Bank"}</small>
        </button>
      ))}
    </div>
  );
}
