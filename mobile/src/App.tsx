import { useCallback, useEffect, useRef, useState } from "react";
import { App as CapApp } from "@capacitor/app";
import { SplashScreen } from "@capacitor/splash-screen";
import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { api, clearToken, loadToken, setSignedOutHandler, type Me, type Party } from "./api";
import { setCurrency } from "./format";
import { Login } from "./Login";
import { setGroups } from "./quick";
import { VoucherTab } from "./VoucherTab";
import { MoneyTab } from "./MoneyTab";
import { More } from "./More";
import { Home, type Go } from "./Home";
import { Icon, type IconName } from "./icons";
import { runBack, Spinner, useUi } from "./ui";
import { AgentCtx, Assistant, SparkIcon } from "./Assistant";
import { MoreCtx } from "./nav";

// Native side (AppLaunchPlugin.java): "freshLaunch" when the app icon is tapped while the app is still in memory
const AppLaunch = registerPlugin<{ addListener(e: "freshLaunch", fn: () => void): Promise<PluginListenerHandle> }>("AppLaunch");

type Tab = "home" | "sales" | "purchase" | "money" | "more";
const TABS: { id: Tab; label: string; icon: IconName }[] = [
  { id: "home", label: "Home", icon: "home" },
  { id: "sales", label: "Sales", icon: "sales" },
  { id: "purchase", label: "Purchase", icon: "purchase" },
  { id: "money", label: "Payments", icon: "payments" },
];

export default function App() {
  const ui = useUi();
  const [state, setState] = useState<"boot" | "login" | "ready" | "offline">("boot");
  const [me, setMe] = useState<Me | null>(null);
  const [offlineMsg, setOfflineMsg] = useState("");
  const [tab, setTab] = useState<Tab>("home");
  // the AI assistant opens over every tab; the tab underneath reloads when it closes (it counts as inactive)
  const [aiOpen, setAiOpen] = useState(false);
  const openAgent = useCallback(() => setAiOpen(true), []);
  // a shortcut from Home or More: which tab, and a counter so the same shortcut can be repeated.
  // Shortcuts open a page (the list), never an entry form straight away.
  const [openReports, setOpenReports] = useState(0);
  const [openParties, setOpenParties] = useState(0);
  // closes More's sub-pages (Parties, statements, Reports) so More opens on its main menu
  const [moreReset, setMoreReset] = useState(0);
  // the header More button always opens More on its main menu
  const openMore = useCallback(() => {
    setAiOpen(false);
    setMoreReset((n) => n + 1);
    setTab("more");
  }, []);
  const [moneyKind, setMoneyKind] = useState<{ kind: "RECEIPT" | "PAYMENT"; n: number; party?: Party }>({ kind: "PAYMENT", n: 0 });
  const go: Go = (where, party) => {
    if (where === "sales") setTab("sales");
    else if (where === "purchase") setTab("purchase");
    else if (where === "reports") (setOpenReports((n) => n + 1), setTab("more"));
    else if (where === "parties") (setOpenParties((n) => n + 1), setTab("more"));
    else (setMoneyKind((m) => ({ kind: where === "receipt" ? "RECEIPT" : "PAYMENT", n: m.n + 1, party })), setTab("money"));
  };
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

  // A fresh launch (app icon) starts More on its main menu. Nothing about the More sub-page is ever
  // saved to storage, so a cold start is always clean; this covers the app still being in memory.
  useEffect(() => {
    const sub = AppLaunch.addListener("freshLaunch", () => setMoreReset((n) => n + 1)).catch(() => null);
    return () => {
      sub.then((s) => s?.remove()).catch(() => {});
    };
  }, []);

  // Android back button: close the open sheet/form first, then go to Home, then leave the app.
  useEffect(() => {
    const sub = CapApp.addListener("backButton", () => {
      if (runBack()) return;
      if (tabRef.current !== "home") setTab("home");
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
    setTab("home");
    setMoreReset((n) => n + 1);
    setState("login");
  };

  if (state === "boot")
    return (
      <div className="boot">
        <img src="hs-logo.png" alt="Husaini Shop" />
        <Spinner />
      </div>
    );
  if (state === "login") return <Login onLoggedIn={start} />;
  if (state === "offline" || !me)
    return (
      <div className="boot">
        <img src="hs-logo.png" alt="Husaini Shop" />
        <div className="error-box">{offlineMsg || "Could not connect."}</div>
        <button type="button" className="btn primary big" onClick={start}>
          Try again
        </button>
      </div>
    );

  return (
    <AgentCtx.Provider value={openAgent}>
    <MoreCtx.Provider value={openMore}>
    <div className="app">
      <main className="tabs">
        <section hidden={tab !== "home"}>
          <Home me={me} active={tab === "home" && !aiOpen} go={go} />
        </section>
        <section hidden={tab !== "sales"}>
          <VoucherTab mode="sale" me={me} active={tab === "sales" && !aiOpen} />
        </section>
        <section hidden={tab !== "purchase"}>
          <VoucherTab mode="purchase" me={me} active={tab === "purchase" && !aiOpen} />
        </section>
        <section hidden={tab !== "money"}>
          <MoneyTab me={me} active={tab === "money" && !aiOpen} want={moneyKind} />
        </section>
        <section hidden={tab !== "more"}>
          <More me={me} onLogout={logout} go={go} active={tab === "more" && !aiOpen} reportsSignal={openReports} partiesSignal={openParties} resetSignal={moreReset} />
        </section>
      </main>
      <nav className="bottom-nav">
        {TABS.slice(0, 2).map((t) => (
          <button type="button" key={t.id} className={tab === t.id ? "on" : ""} aria-current={tab === t.id ? "page" : undefined} onClick={() => setTab(t.id)}>
            <span className="nav-i">
              <Icon name={t.icon} size={22} stroke={tab === t.id ? 2.1 : 1.8} />
            </span>
            <span>{t.label}</span>
          </button>
        ))}
        {/* Shop Agent in the middle of the bar; More is in the screen headers */}
        <button type="button" key="agent" className={"nav-agent" + (aiOpen ? " on" : "")} aria-label="Shop Agent: AI assistant (speak or type)" onClick={openAgent}>
          <span className="agent-orb" aria-hidden>
            <SparkIcon />
          </span>
          <span>Agent</span>
        </button>
        {TABS.slice(2).map((t) => (
          <button type="button" key={t.id} className={tab === t.id ? "on" : ""} aria-current={tab === t.id ? "page" : undefined} onClick={() => setTab(t.id)}>
            <span className="nav-i">
              <Icon name={t.icon} size={22} stroke={tab === t.id ? 2.1 : 1.8} />
            </span>
            <span>{t.label}</span>
          </button>
        ))}
      </nav>
      <Assistant me={me} open={aiOpen} onClose={() => setAiOpen(false)} onSaved={() => {}} />
    </div>
    </MoreCtx.Provider>
    </AgentCtx.Provider>
  );
}
