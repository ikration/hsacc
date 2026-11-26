import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { AuthPage } from "@/components/auth-page";
import { LoginForm } from "@/components/auth-forms";

export const dynamic = "force-dynamic";
export default async function Login() {
  if (await getUser()) redirect("/");
  if ((await db.user.count()) === 0) redirect("/setup");
  return (
    <AuthPage title="Log in">
      <LoginForm />
    </AuthPage>
  );
}
