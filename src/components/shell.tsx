"use client";
import { AgentButton, AssistantPanel } from "./assistant";
import Link from "next/link";
import Image from "next/image";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { logoutAction } from "@/lib/actions";
import { RoleProvider } from "./search-select";
import { ROLE_SHORT, type Role } from "@/lib/roles";
import { Icon, type IconName } from "./icons";

type NavItem = { href: string; label: string; icon: IconName; match: string[] };

// Desktop side menu, in groups
const MENU: { title?: string; items: NavItem[] }[] = [
  { items: [{ href: "/", label: "Home", icon: "home", match: ["/"] }] },
  {
    title: "Daily entries",
    items: [
      { href: "/sales", label: "Sales", icon: "sales", match: ["/sales", "/closing"] },
      { href: "/purchases", label: "Purchases", icon: "purchase", match: ["/purchases"] },
      { href: "/receipts", label: "Receipts", icon: "receipt", match: ["/receipts"] },
      { href: "/payments", label: "Payments", icon: "payments", match: ["/payments", "/money"] },
      { href: "/expenses", label: "Expenses", icon: "expense", match: ["/expenses"] },
    ],
  },
  {
    title: "Accounts",
    items: [
      { href: "/parties", label: "Parties", icon: "customers", match: ["/parties", "/customers", "/suppliers"] },
      { href: "/accounts", label: "Cash & Bank", icon: "bank", match: ["/accounts"] },
    ],
  },
  {
    title: "Business",
    items: [
      { href: "/stock", label: "Inventory", icon: "stock", match: ["/stock"] },
      { href: "/reports", label: "Reports", icon: "reports", match: ["/reports"] },
    ],
  },
];
// Rarely used, owner only
const OWNER: NavItem[] = [
  { href: "/settings", label: "Settings", icon: "settings", match: ["/settings"] },
  { href: "/settings/sales", label: "Narrations", icon: "note", match: ["/settings/sales"] },
  { href: "/settings/import", label: "Import", icon: "import", match: ["/settings/import"] },
  { href: "/history", label: "History", icon: "history", match: ["/history"] },
  { href: "/settings/question-log", label: "Question log", icon: "reports", match: ["/settings/question-log"] },
  { href: "/settings/ai-usage", label: "Shop Agent usage", icon: "reports", match: ["/settings/ai-usage"] },
    { href: "/ai-learning-centre", label: "AI Learning Centre", icon: "reports", match: ["/ai-learning-centre", "/settings/ai-learning"] },
];

// Phone bottom bar: only the everyday screens; everything else is under More
const TABS: NavItem[] = [
  { href: "/", label: "Home", icon: "home", match: ["/"] },
  { href: "/sales", label: "Sales", icon: "sales", match: ["/sales", "/closing"] },
  { href: "/purchases", label: "Purchase", icon: "purchase", match: ["/purchases"] },
  { href: "/payments", label: "Payments", icon: "payments", match: ["/payments", "/money"] },
];

const QUICK: { href: string; label: string; icon: IconName; c: string }[] = [
  { href: "/sales/new?type=retail", label: "Retail sale", icon: "sales", c: "text-sale bg-blue-50" },
  { href: "/sales/day-end", label: "Retail day-end", icon: "closing", c: "text-sale bg-blue-50" },
  { href: "/sales/new?type=wholesale", label: "Wholesale", icon: "sales", c: "text-sale bg-blue-50" },
  { href: "/sales/wholesale-day-end", label: "Wholesale day-end", icon: "closing", c: "text-sale bg-blue-50" },
  { href: "/purchases/new", label: "Purchase", icon: "purchase", c: "text-purchase bg-violet-50" },
  { href: "/money/new?type=RECEIPT", label: "Receipt", icon: "arrowIn", c: "text-good bg-green-50" },
  { href: "/money/new?type=PAYMENT", label: "Payment", icon: "arrowOut", c: "text-bad bg-orange-50" },
  { href: "/expenses/new", label: "Expense", icon: "expense", c: "text-bad bg-orange-50" },
];

/** Entry screens a view-only login can't open. */
const VIEWER_BLOCKED = [/\/(new|edit)$/, /^\/sales\/(wholesale-)?day-end/, /^\/stock\/(count|import|unassigned)/, /^\/closing\/\d/, /^\/parties\/duplicates/];

const MORE_LINKS: NavItem[] = [
  { href: "/receipts", label: "Receipts", icon: "receipt", match: ["/receipts"] },
  { href: "/expenses", label: "Expenses", icon: "expense", match: ["/expenses"] },
  { href: "/stock", label: "Inventory", icon: "stock", match: ["/stock"] },
  { href: "/reports", label: "Reports", icon: "reports", match: ["/reports"] },
  { href: "/parties", label: "Parties", icon: "customers", match: ["/parties", "/customers", "/suppliers"] },
  { href: "/accounts", label: "Cash & Bank", icon: "bank", match: ["/accounts"] },
];

export function Shell({ user, shopName, children }: { user: { name: string; role: string }; shopName: string; children: React.ReactNode }) {
  const path = usePathname();
  const [sheet, setSheet] = useState<null | "more" | "add">(null);
  const [agent, setAgent] = useState(false);
  useEffect(() => setSheet(null), [path]);
  const on = (m: string[]) => m.some((h) => (h === "/" ? path === "/" : path === h || path.startsWith(h + "/")));
  // the most specific match wins (so /settings/sales does not also light up Settings)
  const best = (items: NavItem[]) => {
    let pick: string | null = null, len = -1;
    for (const n of items) for (const h of n.match) if ((h === "/" ? path === "/" : path === h || path.startsWith(h + "/")) && h.length > len) { pick = n.href; len = h.length; }
    return pick;
  };
  const owner = user.role === "OWNER";
  const viewer = user.role === "VIEWER";
  const roleText = ROLE_SHORT[user.role as Role] ?? user.role;
  // a view-only login can open every list, report and PDF, but not the entry screens
  const blocked = viewer && VIEWER_BLOCKED.some((r) => r.test(path));
  const allDesk = [...MENU.flatMap((g) => g.items), ...(owner ? OWNER : [])];
  const deskActive = best(allDesk);
  const tabActive = best(TABS);
  const entry = /\/(new|edit)$/.test(path);
  const back = useBack(path);

  return (
    <RoleProvider role={user.role}>
      <div data-viewer={viewer ? "" : undefined} className="min-h-screen md:grid md:grid-cols-[232px_minmax(0,1fr)]">
        {/* ---------- desktop side menu ---------- */}
        <aside className="no-print sticky top-0 hidden h-screen flex-col overflow-y-auto border-r border-line bg-white px-3 py-4 md:flex">
          <Link prefetch={false} href="/" className="mb-5 block px-2">
            <Image src="/hs-logo.png" alt={shopName} width={634} height={308} className="h-auto w-[150px]" priority />
          </Link>
          <nav className="space-y-4">
            {MENU.map((g, i) => (
              <div key={i}>
                {g.title && <div className="mb-1 px-3 text-[11px] font-semibold uppercase tracking-wider text-[#98a2b3]">{g.title}</div>}
                {g.items.map((n) => (
                  <SideLink key={n.href} n={n} active={deskActive === n.href} />
                ))}
              </div>
            ))}
            {owner && (
              <div>
                <div className="mb-1 px-3 text-[11px] font-semibold uppercase tracking-wider text-[#98a2b3]">Owner</div>
                {OWNER.map((n) => (
                  <SideLink key={n.href} n={n} active={deskActive === n.href} />
                ))}
              </div>
            )}
          </nav>
          <div className="mt-auto flex items-center gap-2.5 border-t border-line px-2 pt-4">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-tint text-sm font-semibold text-navy">{user.name.slice(0, 1).toUpperCase()}</span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold">{user.name}</div>
              <div className="text-xs text-mute">{roleText}</div>
            </div>
            <form action={logoutAction}>
              <button title="Log out" aria-label="Log out" className="flex size-9 items-center justify-center rounded-lg text-mute hover:bg-bg hover:text-ink">
                <Icon name="logout" className="size-[18px]" />
              </button>
            </form>
          </div>
        </aside>

        {/* ---------- phone top bar ---------- */}
        <header className="no-print sticky top-0 z-30 flex h-14 items-center justify-between border-b border-line bg-white/95 px-4 backdrop-blur md:hidden">
          <div className="flex min-w-0 items-center gap-1">
            {path !== "/" && (
              <button type="button" onClick={back} aria-label="Back" className="-ml-1 flex size-10 items-center justify-center rounded-[10px] border-[1.5px] border-navy/40 bg-white text-navy active:bg-tint">
                <Icon name="back" className="size-[22px]" strokeWidth={2} />
              </button>
            )}
            <Link prefetch={false} href="/" aria-label="Home">
              <Image src="/hs-logo.png" alt={shopName} width={634} height={308} className="h-7 w-auto" priority />
            </Link>
          </div>
          <div className="flex items-center gap-1.5">
          {!entry && !viewer && (
            <button onClick={() => setSheet("add")} className="flex h-9 items-center gap-1 rounded-full bg-navy pr-3.5 pl-2.5 text-sm font-semibold text-white">
              <Icon name="plus" className="size-[18px]" strokeWidth={2.2} />
              New
            </button>
          )}
            <AgentButton onClick={() => setAgent(true)} />
          </div>
        </header>

        <main className={`min-w-0 px-4 pt-4 md:px-8 md:pt-7 md:pb-12 ${entry ? "pb-0" : "pb-24"}`}>
          <div className="mx-auto max-w-[1200px]">
            {/* desktop: Shop Agent at the top right of every page */}
            <div className="no-print float-right -mt-3 mb-2 ml-4 hidden md:block">
              <AgentButton onClick={() => setAgent(true)} label />
            </div>
            {path !== "/" && (
              <button type="button" onClick={back} className="no-print -mt-2 mb-4 hidden min-h-10 items-center gap-1.5 rounded-[10px] border-[1.5px] border-navy/40 bg-white pr-4 pl-2.5 text-[15px] font-semibold text-navy shadow-[0_1px_2px_rgba(16,24,40,.06)] transition-colors hover:border-navy hover:bg-tint md:inline-flex">
                <Icon name="back" className="size-[18px]" />
                Back
              </button>
            )}
            {viewer && !blocked && <div className="no-print mb-3 rounded-lg border border-line bg-bg px-3 py-1.5 text-[12.5px] text-mute">View-only access: you can see everything and download PDFs. Changes are turned off.</div>}
            {blocked ? (
              <div className="mx-auto mt-10 max-w-md rounded-2xl border border-line bg-white p-6 text-center">
                <div className="text-lg font-semibold">View-only access</div>
                <p className="mt-2 text-sm text-mute">Your login can view records, reports and PDFs, but can&apos;t add or change entries. Ask the owner if you need to make changes.</p>
                <Link href="/" className="mt-4 inline-block font-semibold text-navy">Go to Home</Link>
              </div>
            ) : (
              children
            )}
          </div>
        </main>

        {/* ---------- phone bottom bar (hidden on entry forms, which have their own Save bar) ---------- */}
        {!entry && (
          <nav className="no-print pb-safe fixed inset-x-0 bottom-0 z-30 border-t border-line bg-white md:hidden">
            <div className="mx-auto grid h-16 max-w-md grid-cols-5">
              {TABS.map((t) => (
                <TabLink key={t.href} href={t.href} label={t.label} icon={t.icon} active={tabActive === t.href && sheet === null} />
              ))}
              <button onClick={() => setSheet(sheet === "more" ? null : "more")} className={`flex flex-col items-center justify-center gap-1 text-[11px] font-medium ${sheet === "more" || (!tabActive && sheet === null) ? "text-navy" : "text-mute"}`}>
                <Icon name="more" className="size-[22px]" strokeWidth={sheet === "more" ? 2.1 : 1.8} />
                More
              </button>
            </div>
          </nav>
        )}

        {sheet && (
          <div className="no-print hs-fade fixed inset-0 z-40 bg-black/35 md:hidden" onClick={() => setSheet(null)}>
            <div className="hs-sheet pb-safe absolute inset-x-0 bottom-0 max-h-[85vh] overflow-y-auto rounded-t-2xl bg-white" onClick={(e) => e.stopPropagation()}>
              <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-line" />
              <div className="px-4 pt-3 pb-20">
                {!viewer && <div className="mb-3 text-[13px] font-semibold text-mute">New entry</div>}
                <div className={`grid grid-cols-3 gap-2 ${viewer ? "hidden" : ""}`}>
                  {QUICK.map((q) => (
                    <Link prefetch={false} key={q.href} href={q.href} onClick={() => setSheet(null)} className="flex flex-col items-center gap-1.5 rounded-xl border border-line py-3 text-[13px] font-medium active:bg-bg">
                      <span className={`flex size-9 items-center justify-center rounded-full ${q.c}`}>
                        <Icon name={q.icon} className="size-5" />
                      </span>
                      {q.label}
                    </Link>
                  ))}
                </div>
                {sheet === "more" && (
                  <>
                    <div className="mt-5 mb-1 text-[13px] font-semibold text-mute">More</div>
                    <div className="divide-y divide-line">
                      {[...MORE_LINKS, ...(owner ? OWNER : [])].map((n) => (
                        <Link prefetch={false} key={n.href} href={n.href} onClick={() => setSheet(null)} className={`flex min-h-12 items-center gap-3 text-[15px] ${on(n.match) ? "font-semibold text-navy" : ""}`}>
                          <Icon name={n.icon} className="size-5 text-mute" />
                          <span className="flex-1">{n.label}</span>
                          <Icon name="chevron" className="size-4 text-[#c0c6d0]" />
                        </Link>
                      ))}
                    </div>
                    <div className="mt-4 flex items-center gap-3 rounded-xl bg-bg p-3">
                      <span className="flex size-9 items-center justify-center rounded-full bg-white text-sm font-semibold text-navy">{user.name.slice(0, 1).toUpperCase()}</span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-semibold">{user.name}</div>
                        <div className="text-xs text-mute">{roleText}</div>
                      </div>
                      <form action={logoutAction}>
                        <button className="min-h-9 rounded-lg border border-line bg-white px-3 text-sm font-semibold">Log out</button>
                      </form>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
        )}
        {/* Shop Agent: the AI assistant (voice or text), opened from the header button */}
        {agent && <AssistantPanel onClose={() => setAgent(false)} />}
      </div>
    </RoleProvider>
  );
}

function SideLink({ n, active }: { n: NavItem; active: boolean }) {
  return (
    <Link prefetch={false} href={n.href} className={`flex min-h-9 items-center gap-2.5 rounded-lg px-3 text-[14px] font-medium transition-colors ${active ? "bg-tint text-navy" : "text-[#344054] hover:bg-bg"}`}>
      <Icon name={n.icon} className={`size-[18px] ${active ? "text-navy" : "text-[#98a2b3]"}`} />
      {n.label}
    </Link>
  );
}

function TabLink({ href, label, icon, active }: { href: string; label: string; icon: IconName; active: boolean }) {
  return (
    <Link prefetch={false} href={href} aria-current={active ? "page" : undefined} className={`flex flex-col items-center justify-center gap-1 text-[11px] font-medium ${active ? "text-navy" : "text-mute"}`}>
      <Icon name={icon} className="size-[22px]" strokeWidth={active ? 2.1 : 1.8} />
      {label}
    </Link>
  );
}

/** Where Back goes when there is no earlier page in this visit: the edit page's record, else the section's list, else Home. */
function parentOf(path: string) {
  const seg = path.split("/").filter(Boolean);
  if (seg.at(-1) === "edit") return "/" + seg.slice(0, -1).join("/");
  return seg.length > 1 ? "/" + seg[0] : "/";
}

/**
 * Back: the previous page of this visit, like the browser's back button. A page opened directly
 * (a fresh tab or a shared link) has no earlier page here, so it goes up to its list instead.
 */
function useBack(path: string) {
  const router = useRouter();
  useEffect(() => {
    try { sessionStorage.setItem("hs_pages", String(Number(sessionStorage.getItem("hs_pages") ?? 0) + 1)); } catch {}
  }, [path]);
  return () => {
    let seen = 0;
    try { seen = Number(sessionStorage.getItem("hs_pages") ?? 0); } catch {}
    if (seen > 1 && window.history.length > 1) router.back();
    else router.push(parentOf(path));
  };
}
