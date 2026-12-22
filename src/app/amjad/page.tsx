import { redirect } from "next/navigation";
import { AmjadQueue } from "@/components/AmjadQueue";
import { getSession } from "@/lib/session";

export const metadata = { title: "Payments to make, Payment vouchers" };

export default async function Page() {
  const session = await getSession();
  if (!session) redirect("/login");
  if (session.role !== "amjad") redirect(`/${session.role}`);
  return <AmjadQueue name={session.name} />;
}
