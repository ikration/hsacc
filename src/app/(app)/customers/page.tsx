import { redirect } from "next/navigation";

// Customers and suppliers are one list now (Parties). Old links still work.
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  redirect("/parties?" + new URLSearchParams({ show: sp.due === "1" ? "receivable" : "CUSTOMER", ...(sp.q ? { q: sp.q } : {}) }).toString());
}
