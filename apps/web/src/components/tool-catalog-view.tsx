"use client";

import Link from "next/link";
import type { Route } from "next";
import { useMemo, useState } from "react";
import InfoHint from "@/components/info-hint";
import { REQUIREMENT_LABELS, toolRequirement } from "@/lib/tool-catalog";

/** Данные каталога передаются с сервера в сериализуемом виде. */
export interface ToolCardData {
  id: string;
  titleRu: string;
  descriptionRu: string;
  tier: string;
}

export interface ToolGroupData {
  id: string;
  title: string;
  description: string;
  tools: ToolCardData[];
}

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

const REQUIREMENT_STYLES: Record<string, string> = {
  yandex: "bg-warning/10 text-warning",
  llm: "bg-info/10 text-info",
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

function TechCard({ tool }: { tool: ToolCardData }) {
  return (
    <Link
      href={`/tools/${tool.id}` as Route}
      className="group relative rounded-lg border border-border bg-card p-4 hover:border-success/30 hover:bg-success/10"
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

/** Каталог инструментов с поиском по названию/описанию и фильтром уровня. */
export default function ToolCatalogView({
  groups,
  advanced,
}: {
  groups: ToolGroupData[];
  advanced: ToolCardData[];
}) {
  const [query, setQuery] = useState("");
  const [tier, setTier] = useState("all");

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matches = (tool: ToolCardData) =>
      (tier === "all" || tool.tier === tier) &&
      (needle === "" || `${tool.titleRu} ${tool.descriptionRu}`.toLowerCase().includes(needle));
    return {
      groups: groups
        .map((group) => ({ ...group, tools: group.tools.filter(matches) }))
        .filter((group) => group.tools.length > 0),
      advanced: advanced.filter(matches),
    };
  }, [groups, advanced, query, tier]);

  const total = visible.groups.reduce((sum, group) => sum + group.tools.length, 0) + visible.advanced.length;

  return (
    <div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <input
          type="search"
          name="tool-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Поиск по названию или описанию"
          aria-label="Поиск инструментов"
          className="w-full max-w-sm rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
        />
        <select
          name="tool-tier"
          value={tier}
          onChange={(event) => setTier(event.target.value)}
          aria-label="Фильтр по уровню"
          className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
        >
          <option value="all">Все уровни</option>
          {Object.entries(TIER_INFO).map(([code, info]) => (
            <option key={code} value={code}>
              {info.label}
            </option>
          ))}
        </select>
        <span className="text-xs text-muted-foreground">Найдено: {total}</span>
      </div>

      <TierLegend />

      {total === 0 ? (
        <p className="mt-6 rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground">
          Ничего не найдено — измените запрос или уровень.
        </p>
      ) : (
        <div className="mt-6 space-y-7">
          {visible.groups.map((group) => (
            <section key={group.id}>
              <h2 className="text-base font-medium text-foreground/80">{group.title}</h2>
              <p className="mt-1 text-xs text-muted-foreground">{group.description}</p>
              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                {group.tools.map((tool) => <TechCard key={tool.id} tool={tool} />)}
              </div>
            </section>
          ))}

          {visible.advanced.length > 0 && (
            <details className="mt-8 rounded-lg border border-border bg-card p-4" open={query.trim() !== ""}>
              <summary className="cursor-pointer text-sm font-medium text-foreground/80">
                Дополнительные и служебные инструменты ({visible.advanced.length})
              </summary>
              <p className="mt-2 text-xs text-muted-foreground">
                Специализированный анализ текстов, кластеризация, очистка HTML, логи и новые операции. Они не нужны для большинства ежедневных задач.
              </p>
              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                {visible.advanced.map((tool) => <TechCard key={tool.id} tool={tool} />)}
              </div>
            </details>
          )}
        </div>
      )}
    </div>
  );
}
