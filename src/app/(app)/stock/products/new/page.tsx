import { db } from "@/lib/db";
import { PageHead } from "@/components/ui";
import { ProductForm } from "@/components/product-form";
export default async function P() {
  const groups = (await db.productGroup.findMany({ orderBy: { name: "asc" } })).map((g) => g.name);
  return (<><PageHead title="New product" sub="Use the same unit you count in. Opening stock is entered under Stock → Adjust / count → Opening stock." /><ProductForm groups={groups} /></>);
}
