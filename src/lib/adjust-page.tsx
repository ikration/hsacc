import { db } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { stockPosition } from "@/lib/ledger";
import { productOpts } from "@/lib/options";
import { AdjustForm, type AdjustInitial } from "@/components/adjust-form";
import { PageHead } from "@/components/ui";
import { todayStr } from "@/lib/dates";

export async function AdjustFormPage({ initial, title }: { initial: AdjustInitial; title: string }) {
  const [products, pos, user] = await Promise.all([productOpts(initial.lines.map((l) => l.productId)), stockPosition(todayStr()), getUser()]);
  const stock = Object.fromEntries(pos.map((p) => [p.product.id, p.qty.toNumber()]));
  void db;
  return (<><PageHead title={title} /><AdjustForm products={products} stock={stock} initial={initial} isOwner={user?.role === "OWNER"} /></>);
}
