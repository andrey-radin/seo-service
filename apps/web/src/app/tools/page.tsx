import Link from "next/link";
import { requireUser } from "@/lib/session";
import AppShell from "@/components/app-shell";
import ToolCatalogView, { type ToolCardData } from "@/components/tool-catalog-view";
import { listTools } from "@seo/tools";
import { buildToolCatalog } from "@/lib/tool-catalog";

export const dynamic = "force-dynamic";

function toCard(tool: ReturnType<typeof listTools>[number]): ToolCardData {
  return {
    id: tool.id,
    titleRu: tool.titleRu,
    descriptionRu: tool.descriptionRu,
    tier: tool.tier,
  };
}

/** Каталог одиночных инструментов. Сценарии и действия проекта живут в своих разделах. */
export default async function ToolsPage() {
  await requireUser();
  const catalog = buildToolCatalog(listTools());
  const primaryCount = catalog.groups.reduce((total, group) => total + group.tools.length, 0);

  return (
    <AppShell>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">Инструменты</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Отдельные операции для точечной работы. Для готовой цепочки используйте{" "}
            <Link href="/scenarios" className="text-success hover:underline">сценарии</Link>;
            импорт, экспорт и удаление находятся внутри проекта.
          </p>
        </div>
        <span className="rounded bg-muted px-2 py-1 text-xs text-muted-foreground">
          {primaryCount} основных
        </span>
      </div>

      <ToolCatalogView
        groups={catalog.groups.map((group) => ({
          id: group.id,
          title: group.title,
          description: group.description,
          tools: group.tools.map(toCard),
        }))}
        advanced={catalog.advanced.map(toCard)}
      />
    </AppShell>
  );
}
