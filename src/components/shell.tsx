"use client";
import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { logoutAction } from "@/lib/actions";
import { RoleProvider } from "./search-select";

const NAV = [
  { href: "/", label: "Dashboard", match: ["/"] },
  { href: "/sales", label: "Daily Sales", match: ["/sales", "/closing"] },
  { href: "/purchases", label: "Purchases & Stock", match: ["/purchases", "/stock"] },
  { href: "/customers", label: "Customer Accounts", match: ["/customers"] },
  { href: "/suppliers", label: "Supplier Accounts", match: ["/suppliers"] },
  { href: "/receipts", label: "Payment Receipts", match: ["/receipts"] },
  { href: "/payments", label: "Supplier Payments", match: ["/payments"] },
  { href: "/expenses", label: "Expenses", match: ["/expenses"] },
  { href: "/accounts", label: "Cash & Bank", match: ["/accounts"] },
  { href: "/reports", label: "Reports", match: ["/reports"] },
];
// Rarely used, owner only: kept out of the main menu
const MORE = [
  { href: "/settings/import", label: "Import (WhatsApp / Excel)" },
  { href: "/settings/sales", label: "Narrations" },
  { href: "/settings", label: "Settings" },
  { href: "/history", label: "History" },
];

const QUICK = [
  { href: "/sales/new?type=retail", label: "New retail sale", sub: "Day's counter sales by group and value", c: "bg-good", k: "R" },
  { href: "/sales/new?type=wholesale", label: "New wholesale sale", sub: "Customer, goods by narration, value", c: "bg-navy", k: "W" },
  { href: "/money/new?type=RECEIPT", label: "Receive payment", sub: "Customer pays their balance", c: "bg-good", k: "+" },
  { href: "/money/new?type=PAYMENT", label: "Supplier payment", sub: "Includes advances", c: "bg-bad", k: "−" },
  { href: "/purchases/new", label: "Add purchase", sub: "Item, qty and total amount", c: "bg-navy", k: "P" },
  { href: "/expenses/new", label: "Add expense", sub: "Rent, salary, transport", c: "bg-brand", k: "E" },
];

export function Shell({ user, shopName, children }: { user: { name: string; role: string }; shopName: string; children: React.ReactNode }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const active = (m: string[]) => m.some((h) => (h === "/" ? path === "/" : path.startsWith(h)));
  const nav = NAV;
  const more = user.role === "OWNER" ? MORE : [];

  return (
    <RoleProvider role={user.role}>
    <div className="min-h-screen md:grid md:grid-cols-[220px_minmax(0,1fr)]">
      <aside className="no-print sticky top-0 hidden h-screen flex-col gap-0.5 overflow-y-auto bg-navy p-3 text-white md:flex">
        <Link prefetch={false} href="/" className="mb-3 rounded-lg bg-white p-1.5">
          <Image src="/logo.png" alt={shopName} width={848} height={321} className="h-auto w-full" priority />
        </Link>
        {nav.map((n) => (
          <Link prefetch={false} key={n.href} href={n.href} className={`rounded-lg px-3 py-2 text-sm font-medium ${active(n.match) ? "bg-white/15 text-white" : "text-blue-100 hover:bg-white/10"}`}>
            {n.label}
          </Link>
        ))}
        <div className="mt-auto border-t border-white/15 pt-3 text-sm text-blue-100">
          {more.length > 0 && (
            <div className="mb-3 flex flex-wrap gap-x-3 gap-y-1 text-xs">
              {more.map((m) => <Link prefetch={false} key={m.href} href={m.href} className="underline-offset-2 hover:underline">{m.label}</Link>)}
            </div>
          )}
          <div className="font-semibold text-white">{user.name}</div>
          <div className="text-xs">{user.role === "OWNER" ? "Owner" : "Staff"}</div>
          <form action={logoutAction}>
            <button className="mt-2 text-xs underline">Log out</button>
          </form>
        </div>
      </aside>

      <header className="no-print sticky top-0 z-20 flex items-center justify-between border-b border-line bg-white px-4 py-2 md:hidden">
        <Link prefetch={false} href="/">
          <Image src="/logo.png" alt={shopName} width={848} height={321} className="h-8 w-auto" priority />
        </Link>
        <details className="relative">
          <summary className="cursor-pointer list-none rounded-lg border border-line px-3 py-1.5 text-sm font-semibold">Menu</summary>
          <div className="absolute right-0 mt-2 w-56 rounded-xl border border-line bg-white p-2 shadow-lg">
            {nav.map((n) => (
              <Link prefetch={false} key={n.href} href={n.href} className={`block rounded-lg px-3 py-2 text-sm ${active(n.match) ? "bg-tint font-semibold text-navy" : ""}`}>
                {n.label}
              </Link>
            ))}
            {more.map((m) => (
              <Link prefetch={false} key={m.href} href={m.href} className="block rounded-lg px-3 py-1.5 text-xs text-mute">{m.label}</Link>
            ))}
            <form action={logoutAction} className="border-t border-line px-3 pt-2">
              <button className="text-sm text-mute">Log out ({user.name})</button>
            </form>
          </div>
        </details>
      </header>

      <main className="min-w-0 px-4 pb-28 pt-4 md:px-7 md:pb-10 md:pt-6">
        <div className="mx-auto max-w-[1240px]">{children}</div>
      </main>

      {/* Phone: big + button for quick entries (hidden on entry forms, which have their own save bar) */}
      {!/\/(new|edit)$/.test(path) && <button
        aria-label="Add entry"
        onClick={() => setOpen(true)}
        className="no-print fixed bottom-5 left-1/2 z-30 flex h-14 w-14 -translate-x-1/2 items-center justify-center rounded-full bg-brand text-3xl font-light text-white shadow-lg md:hidden"
      >
        +
      </button>}
      {open && (
        <div className="no-print fixed inset-0 z-40 bg-black/30 md:hidden" onClick={() => setOpen(false)}>
          <div className="absolute inset-x-0 bottom-0 rounded-t-2xl bg-white p-4" onClick={(e) => e.stopPropagation()}>
            <div className="mb-2 font-semibold">Add</div>
            {QUICK.map((q) => (
              <Link prefetch={false} key={q.href} href={q.href} onClick={() => setOpen(false)} className="flex items-center gap-3 border-b border-line py-3 last:border-0">
                <span className={`flex h-9 w-9 items-center justify-center rounded-lg font-bold text-white ${q.c}`}>{q.k}</span>
                <span>
                  <span className="block font-semibold">{q.label}</span>
                  <span className="block text-[13px] text-mute">{q.sub}</span>
                </span>
              </Link>
            ))}
          </div>
        </div>
      )}
    </div>
    </RoleProvider>
  );
}
