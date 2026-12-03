import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { getSettings } from "@/lib/settings";
import { Shell } from "@/components/shell";
import { DISCLAIMER } from "@/lib/pdf/disclaimer";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await getUser();
  if (!user) redirect((await db.user.count()) === 0 ? "/setup" : "/login");
  const s = await getSettings();
  return (
    <Shell user={user} shopName={s.shopName}>
      {children}
      {/* printed (Print / PDF from the browser) at the end of every page, like the branded PDFs */}
      <div className="print-only mt-6 text-center text-[10px] text-[#5b6170]">{DISCLAIMER}</div>
    </Shell>
  );
}
