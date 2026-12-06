import AppHeader from "./app-header";
import AppSidebar from "./app-sidebar";
import { getCurrentUser } from "@/lib/session";
import { getDb, withWorkspace } from "@/lib/db";
import { listAccessibleProjects } from "@seo/db";

/**
 * Разметка защищённых страниц: левая навигация + хедер + контент.
 * Сайдбар требует сессию; на публичной странице входа AppShell не используется.
 */
export default async function AppShell({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();

  if (!user) {
    // Запасной вариант: shell без сайдбара (не должен случаться за requireUser).
    return (
      <div className="min-h-screen bg-zinc-50">
        <AppHeader />
        <main className="mx-auto max-w-5xl px-6 py-8">{children}</main>
      </div>
    );
  }

  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  const projects = await withWorkspace(user.workspaceId, () =>
    listAccessibleProjects(getDb(), actor),
  );

  return (
    <div className="flex min-h-screen bg-zinc-50">
      <AppSidebar
        user={{ id: user.id, name: user.name, role: user.role }}
        projects={projects.map((p) => ({ id: p.id, name: p.name, domain: p.domain }))}
      />
      <div className="flex min-w-0 flex-1 flex-col border-l border-zinc-200">
        <AppHeader />
        <main className="flex-1 px-4 py-8 sm:px-8">{children}</main>
      </div>
    </div>
  );
}
