"use client";
import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { logoutAction } from "@/lib/actions";

const NAV = [
  { href: "/", label: "Dashboard" },
  { href: "/closing", label: "Daily closing" },
  { href: "/purchases", label: "Purchases" },
  { href: "/money", label: "Payments & Receipts" },
  { href: "/stock", label: "Stock" },
  { href: "/parties", label: "Parties" },
  { href: "/accounts", label: "Cash & Bank" },
  { href: "/expenses", label: "Expenses" },
  { href: "/reports", label: "Reports" },
  { href: "/history", label: "History" },
  { href: "/settings", label: "Settings" },
];

const QUICK = [
  { href: "/closing", label: "Daily closing", sub: "Qty sold and sales per product", c: "bg-navy", k: "S" },
  { href: "/purchases/new", label: "Purchase", sub: "Product, qty and total amount", c: "bg-navy", k: "P" },
  { href: "/money/new?type=PAYMENT", label: "Payment to supplier", sub: "Includes advances", c: "bg-bad", k: "−" },
  { href: "/money/new?type=RECEIPT", label: "Receipt from customer", sub: "Reduces what they owe", c: "bg-good", k: "+" },
  { href: "/expenses/new", label: "Expense", sub: "Rent, salary, transport", c: "bg-brand", k: "E" },
  { href: "/stock/adjust/new", label: "Stock adjustment", sub: "Count difference, damage", c: "bg-mute", k: "±" },
];

export function Shell({ user, shopName, children }: { user: { name: string; role: string }; shopName: string; children: React.ReactNode }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const active = (h: string) => (h === "/" ? path === "/" : path.startsWith(h));
  const nav = NAV.filter((n) => n.href !== "/settings" || user.role === "OWNER");

  return (
    <div className="min-h-screen md:grid md:grid-cols-[220px_minmax(0,1fr)]">
      <aside className="no-print sticky top-0 hidden h-screen flex-col gap-0.5 overflow-y-auto bg-navy p-3 text-white md:flex">
        <Link href="/" className="mb-3 rounded-lg bg-white p-1.5">
          <Image src="/logo.png" alt={shopName} width={848} height={321} className="h-auto w-full" priority />
        </Link>
        {nav.map((n) => (
          <Link key={n.href} href={n.href} className={`rounded-lg px-3 py-2 text-sm font-medium ${active(n.href) ? "bg-white/15 text-white" : "text-blue-100 hover:bg-white/10"}`}>
            {n.label}
          </Link>
        ))}
        <div className="mt-auto border-t border-white/15 pt-3 text-sm text-blue-100">
          <div className="font-semibold text-white">{user.name}</div>
          <div className="text-xs">{user.role === "OWNER" ? "Owner" : "Staff"}</div>
          <form action={logoutAction}>
            <button className="mt-2 text-xs underline">Log out</button>
          </form>
        </div>
      </aside>

      <header className="no-print sticky top-0 z-20 flex items-center justify-between border-b border-line bg-white px-4 py-2 md:hidden">
        <Link href="/">
          <Image src="/logo.png" alt={shopName} width={848} height={321} className="h-8 w-auto" priority />
        </Link>
        <details className="relative">
          <summary className="cursor-pointer list-none rounded-lg border border-line px-3 py-1.5 text-sm font-semibold">Menu</summary>
          <div className="absolute right-0 mt-2 w-56 rounded-xl border border-line bg-white p-2 shadow-lg">
            {nav.map((n) => (
              <Link key={n.href} href={n.href} className={`block rounded-lg px-3 py-2 text-sm ${active(n.href) ? "bg-tint font-semibold text-navy" : ""}`}>
                {n.label}
              </Link>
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

      {/* Phone: big + button for quick entries */}
      <button
        aria-label="Add entry"
        onClick={() => setOpen(true)}
        className="no-print fixed bottom-5 left-1/2 z-30 flex h-14 w-14 -translate-x-1/2 items-center justify-center rounded-full bg-brand text-3xl font-light text-white shadow-lg md:hidden"
      >
        +
      </button>
      {open && (
        <div className="no-print fixed inset-0 z-40 bg-black/30 md:hidden" onClick={() => setOpen(false)}>
          <div className="absolute inset-x-0 bottom-0 rounded-t-2xl bg-white p-4" onClick={(e) => e.stopPropagation()}>
            <div className="mb-2 font-semibold">Add</div>
            {QUICK.map((q) => (
              <Link key={q.href} href={q.href} onClick={() => setOpen(false)} className="flex items-center gap-3 border-b border-line py-3 last:border-0">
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
  );
}
