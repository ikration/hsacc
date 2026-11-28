import { PageHead, Card, Notice } from "@/components/ui";
import { ImportForm } from "@/components/stock-forms";
import { getUser } from "@/lib/auth";

export default async function ImportPage() {
  const user = await getUser();
  return (
    <>
      <PageHead title="Import items" sub="Add many items at once by copying columns from Excel." />
      {user?.role !== "OWNER" ? <Notice tone="info">Only the owner can import items.</Notice> : <Card><ImportForm /></Card>}
    </>
  );
}
