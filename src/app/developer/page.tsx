import { redirect } from "next/navigation";
import { DeveloperDashboard } from "@/components/DeveloperDashboard";
import { getSession } from "@/lib/session";

export const metadata = { title: "History, Payment vouchers" };

export default async function Page() {
  const session = await getSession();
  if (!session) redirect("/login");
  if (session.role !== "developer") redirect(`/${session.role}`);
  return <DeveloperDashboard name={session.name} />;
}
