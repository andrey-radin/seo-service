import Link from "next/link";
import { requireUser } from "@/lib/session";
import AppShell from "@/components/app-shell";
import ProjectForm from "@/components/project-form";

export const dynamic = "force-dynamic";

export default async function NewProjectPage() {
  await requireUser();
  return (
    <AppShell>
      <Link href="/projects" className="text-sm text-zinc-500 hover:text-zinc-700">
        ← Проекты
      </Link>
      <h1 className="mt-2 text-xl font-semibold text-zinc-900">Новый проект</h1>
      <p className="mt-1 text-sm text-zinc-500">Настройки можно изменить после создания.</p>
      <div className="mt-6 max-w-xl rounded-lg border border-zinc-200 bg-white p-6">
        <ProjectForm />
      </div>
    </AppShell>
  );
}
