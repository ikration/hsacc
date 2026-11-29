import { useCallback, useEffect, useRef, useState } from "react";
import { App as CapApp } from "@capacitor/app";
import { SplashScreen } from "@capacitor/splash-screen";
import { api, clearToken, loadToken, setSignedOutHandler, type Me } from "./api";
import { setCurrency } from "./format";
import { Login } from "./Login";
import { setGroups } from "./quick";
import { VoucherTab } from "./VoucherTab";
import { MoneyTab } from "./MoneyTab";
import { Profile } from "./Profile";
import { runBack, Spinner, useUi } from "./ui";

type Tab = "sales" | "purchase" | "money" | "profile";
const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: "sales", label: "Sales", icon: "M3 3h2l2.4 11.2a2 2 0 0 0 2 1.6h7.7a2 2 0 0 0 2-1.5L21 7H6.2M10 20.5a1 1 0 1 1-2 0 1 1 0 0 1 2 0Zm9 0a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z" },
  { id: "purchase", label: "Purchase", icon: "M21 8 12 3 3 8v8l9 5 9-5V8Zm-9 5L3 8m9 5 9-5m-9 5v8" },
  { id: "money", label: "Pay / Receive", icon: "M3 7h18v10H3zM7 12h.01M17 12h.01M12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z" },
  { id: "profile", label: "Profile", icon: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-8 9a8 8 0 0 1 16 0" },
];

export default function App() {
  const ui = useUi();
  const [state, setState] = useState<"boot" | "login" | "ready" | "offline">("boot");
  const [me, setMe] = useState<Me | null>(null);
  const [offlineMsg, setOfflineMsg] = useState("");
  const [tab, setTab] = useState<Tab>("sales");
  const tabRef = useRef(tab);
  tabRef.current = tab;

  const start = useCallback(async () => {
    setState("boot");
    const token = await loadToken();
    if (!token) {
      setState("login");
      return;
    }
    try {
      const m = await api<Me>("/me");
      setCurrency(m.currency);
      setGroups(m.groups);
      setMe(m);
      setState("ready");
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 401) setState("login");
      else {
        setOfflineMsg((e as Error).message);
        setState("offline");
      }
    }
  }, []);

  useEffect(() => {
    setSignedOutHandler(() => {
      setMe(null);
      setState("login");
      ui.toast("Your login has expired. Please log in again.", "error");
    });
    start().finally(() => SplashScreen.hide().catch(() => {}));
  }, [start, ui]);

  // Android back button: close the open sheet/form first, then go to Sales, then leave the app.
  useEffect(() => {
    const sub = CapApp.addListener("backButton", () => {
      if (runBack()) return;
      if (tabRef.current !== "sales") setTab("sales");
      else CapApp.minimizeApp().catch(() => {});
    });
    return () => {
      sub.then((s) => s.remove()).catch(() => {});
    };
  }, []);

  const logout = async () => {
    await api("/logout", { method: "POST" }).catch(() => {});
    await clearToken();
    for (const k of ["hs_draft_sale", "hs_draft_purchase"]) localStorage.removeItem(k);
    setMe(null);
    setTab("sales");
    setState("login");
  };

  if (state === "boot")
    return (
      <div className="boot">
        <img src="logo.png" alt="Husaini Shop" />
        <Spinner />
      </div>
    );
  if (state === "login") return <Login onLoggedIn={start} />;
  if (state === "offline" || !me)
    return (
      <div className="boot">
        <img src="logo.png" alt="Husaini Shop" />
        <div className="error-box">{offlineMsg || "Could not connect."}</div>
        <button type="button" className="btn primary big" onClick={start}>
          Try again
        </button>
      </div>
    );

  return (
    <div className="app">
      <main className="tabs">
        <section hidden={tab !== "sales"}>
          <VoucherTab mode="sale" me={me} active={tab === "sales"} />
        </section>
        <section hidden={tab !== "purchase"}>
          <VoucherTab mode="purchase" me={me} active={tab === "purchase"} />
        </section>
        <section hidden={tab !== "money"}>
          <MoneyTab me={me} active={tab === "money"} />
        </section>
        <section hidden={tab !== "profile"}>
          <Profile me={me} onLogout={logout} />
        </section>
      </main>
      <nav className="bottom-nav">
        {TABS.map((t) => (
          <button type="button" key={t.id} className={tab === t.id ? "on" : ""} aria-current={tab === t.id ? "page" : undefined} onClick={() => setTab(t.id)}>
            <svg viewBox="0 0 24 24" aria-hidden>
              <path d={t.icon} />
            </svg>
            <span>{t.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
