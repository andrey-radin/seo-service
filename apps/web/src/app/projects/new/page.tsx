import Link from "next/link";
import { requireUser } from "@/lib/session";
import AppShell from "@/components/app-shell";
import ProjectForm from "@/components/project-form";
import { Card } from "@/components/ui/card";

export const dynamic = "force-dynamic";

export default async function NewProjectPage() {
  await requireUser();
  return (
    <AppShell>
      <Link href="/projects" className="text-sm text-muted-foreground hover:text-foreground/80">
        ← Проекты
      </Link>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight text-foreground">Новый проект</h1>
      <p className="mt-1 text-sm text-muted-foreground">Настройки можно изменить после создания.</p>
      <Card className="mt-6 max-w-xl rounded-lg border border-border bg-card p-6">
        <ProjectForm />
      </Card>
    </AppShell>
  );
}
