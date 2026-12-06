import Link from "next/link";
import type { Route } from "next";
import { requireUser } from "@/lib/session";
import AppShell from "@/components/app-shell";
import InfoHint from "@/components/info-hint";
import { listTools } from "@seo/tools";
import { buildToolCatalog, REQUIREMENT_LABELS, toolRequirement } from "@/lib/tool-catalog";

export const dynamic = "force-dynamic";

/** Уровни инструментов — человеческие названия вместо T1/T2/T3. */
const TIER_INFO: Record<string, { label: string; hint: string }> = {
  T1: {
    label: "Базовый",
    hint: "Обход сайта, импорт, списки, проверки по уже загруженным данным. Обычно не требует внешних ключей.",
  },
  T2: {
    label: "Продвинутый",
    hint: "Поисковая выдача, аудит, интеграции и нейросети. Часть инструментов требует ключей (Yandex Cloud / Вебмастер).",
  },
  T3: {
    label: "Контент и ИИ",
    hint: "Генерация текстов, метатегов, тем и других материалов через LLM.",
  },
};

function TierBadge({ tier }: { tier: string }) {
  const info = TIER_INFO[tier] ?? { label: tier, hint: "" };
  return (
    <span
      title={`${tier} · ${info.hint}`}
      className="cursor-help rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground"
    >
      {info.label}
    </span>
  );
}

const REQUIREMENT_STYLES: Record<string, string> = {
  yandex: "bg-amber-500/10 text-amber-300",
  llm: "bg-violet-500/10 text-violet-300",
};

function RequirementBadge({ toolId }: { toolId: string }) {
  const requirement = toolRequirement(toolId);
  if (!requirement) return null;
  return (
    <span
      title={
        requirement === "yandex"
          ? "Для запуска нужен OAuth-токен Яндекса в настройках проекта"
          : "Для запуска нужна настроенная LLM-модель"
      }
      className={`cursor-help rounded px-2 py-0.5 text-[11px] ${REQUIREMENT_STYLES[requirement]}`}
    >
      {REQUIREMENT_LABELS[requirement]}
    </span>
  );
}

function TierLegend() {
  return (
    <p className="mt-1 text-xs text-muted-foreground">
      Уровни:{" "}
      {Object.entries(TIER_INFO).map(([code, info], index) => (
        <span key={code}>
          {index > 0 ? " · " : ""}
          <span className="font-medium text-muted-foreground">{info.label}</span> — {info.hint}
        </span>
      ))}
      <span className="ml-2">
        Бейдж «Нужен ключ» — для запуска потребуется подключение Яндекса или LLM-модель.
      </span>
    </p>
  );
}

function ToolCard({ tool }: { tool: ReturnType<typeof listTools>[number] }) {
  return (
    <Link
      href={`/tools/${tool.id}` as Route}
      className="group relative rounded-lg border border-border bg-card p-4 hover:border-emerald-500/30 hover:bg-emerald-500/10/30"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-foreground/90">{tool.titleRu}</span>
        <span className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          <RequirementBadge toolId={tool.id} />
          <TierBadge tier={tool.tier} />
          <InfoHint title={tool.titleRu} description={tool.descriptionRu} />
        </span>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">{tool.descriptionRu}</p>
    </Link>
  );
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
            <Link href="/scenarios" className="text-emerald-400 hover:underline">сценарии</Link>;
            импорт, экспорт и удаление находятся внутри проекта.
          </p>
        </div>
        <span className="rounded bg-muted px-2 py-1 text-xs text-muted-foreground">
          {primaryCount} основных
        </span>
      </div>
      <TierLegend />

      <div className="mt-6 space-y-7">
        {catalog.groups.map((group) => (
          <section key={group.id}>
            <h2 className="text-base font-medium text-foreground/80">{group.title}</h2>
            <p className="mt-1 text-xs text-muted-foreground">{group.description}</p>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              {group.tools.map((tool) => <ToolCard key={tool.id} tool={tool} />)}
            </div>
          </section>
        ))}
      </div>

      {catalog.advanced.length > 0 && (
        <details className="mt-8 rounded-lg border border-border bg-card p-4">
          <summary className="cursor-pointer text-sm font-medium text-foreground/80">
            Дополнительные и служебные инструменты ({catalog.advanced.length})
          </summary>
          <p className="mt-2 text-xs text-muted-foreground">
            Специализированный анализ текстов, кластеризация, очистка HTML, логи и новые операции. Они не нужны для большинства ежедневных задач.
          </p>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            {catalog.advanced.map((tool) => <ToolCard key={tool.id} tool={tool} />)}
          </div>
        </details>
      )}
    </AppShell>
  );
}
