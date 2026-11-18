import { requireUser } from "@/lib/session";
import AppShell from "@/components/app-shell";
import NotificationsPanel from "@/components/notifications-panel";

export const dynamic = "force-dynamic";

/** Центр уведомлений (§24). */
export default async function NotificationsPage() {
  await requireUser();
  return (
    <AppShell>
      <NotificationsPanel />
    </AppShell>
  );
}
