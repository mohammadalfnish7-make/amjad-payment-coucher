import { redirect } from "next/navigation";
import { AmeerDesk } from "@/components/AmeerDesk";
import { getSession } from "@/lib/session";

export const metadata = { title: "New voucher, Payment vouchers" };

export default async function Page() {
  const session = await getSession();
  if (!session) redirect("/login");
  if (session.role !== "ameer") redirect(`/${session.role}`);
  return <AmeerDesk name={session.name} />;
}
