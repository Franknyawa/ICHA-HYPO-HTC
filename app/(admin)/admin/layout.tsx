import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { SessionGuard } from "@/components/commercial/SessionGuard";
import { AdminShell } from "@/components/admin/AdminShell";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  if (!session) redirect("/login");
  return (
    <>
      <SessionGuard />
      <AdminShell role={session.role}>{children}</AdminShell>
    </>
  );
}
