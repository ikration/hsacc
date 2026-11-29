import type { Me } from "./api";
import { API_URL } from "./api";
import type { Go } from "./Home";
import { Icon, type IconName } from "./icons";
import { useUi } from "./ui";

declare const __APP_VERSION__: string;

// Pages that live in the web portal; tapping opens them in the phone's browser
const PORTAL: { path: string; label: string; icon: IconName }[] = [
  { path: "/stock", label: "Inventory", icon: "stock" },
  { path: "/reports", label: "Reports", icon: "reports" },
  { path: "/customers", label: "Customers", icon: "customers" },
  { path: "/suppliers", label: "Suppliers", icon: "suppliers" },
  { path: "/accounts", label: "Cash & Bank", icon: "bank" },
  { path: "/expenses", label: "Expenses", icon: "expense" },
];

/** More: receipts, the portal's other pages, the signed-in user and log out. */
export function More({ me, onLogout, go }: { me: Me; onLogout: () => void; go: Go }) {
  const ui = useUi();
  return (
    <div className="screen">
      <header className="bar">
        <h1>More</h1>
      </header>
      <div className="scroll">
        <div className="who">
          <span className="avatar">{me.user.name.slice(0, 1).toUpperCase()}</span>
          <div style={{ minWidth: 0 }}>
            <b>{me.user.name}</b>
            <small>
              {me.user.role === "OWNER" ? "Owner" : "Staff"} · {me.user.username} · {me.shopName}
            </small>
          </div>
        </div>

        <div className="cap">Entries</div>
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
        </ul>

        <div className="cap">Open portal</div>
        <ul className="menu">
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
  );
}
