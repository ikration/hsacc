import type { Me } from "./api";
import { API_URL } from "./api";
import { useUi } from "./ui";

declare const __APP_VERSION__: string;

export function Profile({ me, onLogout }: { me: Me; onLogout: () => void }) {
  const ui = useUi();
  return (
    <div className="screen">
      <header className="bar">
        <h1>Profile</h1>
      </header>
      <div className="scroll pad">
        <div className="profile-logo">
          <img src="logo.png" alt="Husaini Shop" />
        </div>
        <div className="card">
          <div className="kv">
            <span>Name</span>
            <b>{me.user.name}</b>
          </div>
          <div className="kv">
            <span>Username</span>
            <b>{me.user.username}</b>
          </div>
          <div className="kv">
            <span>Role</span>
            <b>{me.user.role === "OWNER" ? "Owner" : "Staff"}</b>
          </div>
          <div className="kv">
            <span>Shop</span>
            <b>{me.shopName}</b>
          </div>
          <div className="kv">
            <span>Connected to</span>
            <b className="wrap">{API_URL.replace(/^https?:\/\//, "")}</b>
          </div>
          <div className="kv">
            <span>App version</span>
            <b>{__APP_VERSION__}</b>
          </div>
        </div>
        <button
          type="button"
          className="btn danger big block"
          onClick={async () => {
            if (await ui.confirm({ title: "Log out?", text: "You will need your username and password to log in again.", ok: "Log out", danger: true })) onLogout();
          }}
        >
          Log out
        </button>
      </div>
    </div>
  );
}
