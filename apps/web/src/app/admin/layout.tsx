import { redirect } from "next/navigation";
import AppShell from "@/components/app-shell";
import AdminNav from "@/components/admin-nav";
import { requireUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * §25: Admin UI. Все вложенные страницы доступны только администратору —
 * сам layout уже отклоняет не-админов, а API-маршруты дублируют проверку.
 */
export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await requireUser();
  if (user.role !== "admin") redirect("/");

  return (
    <AppShell>
      <div className="flex flex-col gap-4 md:flex-row md:gap-6">
        <AdminNav />
        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </AppShell>
  );
}
