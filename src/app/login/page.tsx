import { redirect } from "next/navigation";
import { LoginForm } from "@/components/LoginForm";
import { getSession } from "@/lib/session";

export const metadata = { title: "Sign in, Payment vouchers" };

export default async function LoginPage() {
  const session = await getSession();
  if (session) redirect(`/${session.role}`);
  return <LoginForm />;
}
