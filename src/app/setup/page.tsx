import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { AuthPage } from "@/components/auth-page";
import { SetupForm } from "@/components/auth-forms";

export const dynamic = "force-dynamic";
export default async function Setup() {
  if ((await db.user.count()) > 0) redirect("/login");
  return (
    <AuthPage title="First-time setup: create the owner">
      <SetupForm />
    </AuthPage>
  );
}
