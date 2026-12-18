"use client";

import Link from "next/link";
import type { Route } from "next";
import { useMemo, useRef, useState } from "react";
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
    <div className="relative min-w-0 rounded-lg border border-border bg-card hover:border-success/30 hover:bg-success/10">
      <Link href={`/tools/${tool.id}` as Route} className="block h-full rounded-lg p-4 wrap-anywhere">
        <span className="block pr-9 font-semibold text-foreground">{tool.titleRu}</span>
        <p className="mt-2 text-sm text-muted-foreground">{tool.descriptionRu}</p>
        <span className="mt-3 flex flex-wrap items-center gap-1.5">
          <RequirementBadge toolId={tool.id} />
          <TierBadge tier={tool.tier} />
        </span>
      </Link>
      <div className="absolute top-4 right-4 wrap-anywhere [&_[role=tooltip]]:max-w-[calc(100vw-5rem)]">
        <InfoHint title={tool.titleRu} description={tool.descriptionRu} />
      </div>
    </div>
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
  const [groupId, setGroupId] = useState("all");
  const search = useRef<HTMLInputElement>(null);
  const filtered = query.trim() !== "" || tier !== "all" || groupId !== "all";

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matches = (tool: ToolCardData) =>
      (tier === "all" || tool.tier === tier) &&
      (needle === "" || `${tool.titleRu} ${tool.descriptionRu} ${tool.id}`.toLowerCase().includes(needle));
    return {
      groups: groups
        .filter((group) => groupId === "all" || group.id === groupId)
        .map((group) => ({ ...group, tools: group.tools.filter(matches) }))
        .filter((group) => group.tools.length > 0),
      advanced: groupId === "all" || groupId === "advanced" ? advanced.filter(matches) : [],
    };
  }, [groups, advanced, query, tier, groupId]);

  const total = visible.groups.reduce((sum, group) => sum + group.tools.length, 0) + visible.advanced.length;
  const fieldClass = "min-h-11 min-w-0 max-w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground";
  const advancedTitle = `Дополнительные инструменты (${visible.advanced.length})`;
  const advancedCards = (
    <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
      {visible.advanced.map((tool) => <TechCard key={tool.id} tool={tool} />)}
    </div>
  );

  return (
    <div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <input
          ref={search}
          type="search"
          name="tool-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Название, описание или ID"
          aria-label="Поиск инструментов"
          className={`${fieldClass} grow basis-64`}
        />
        <select name="tool-group" aria-label="Группа инструментов" value={groupId}
          onChange={(event) => setGroupId(event.target.value)} className={fieldClass}>
          <option value="all">Все группы</option>
          {groups.map((group) => <option key={group.id} value={group.id}>{group.title}</option>)}
          {advanced.length > 0 && <option value="advanced">Дополнительные инструменты</option>}
        </select>
        <select
          name="tool-tier"
          value={tier}
          onChange={(event) => setTier(event.target.value)}
          aria-label="Фильтр по уровню"
          className={fieldClass}
        >
          <option value="all">Все уровни</option>
          {Object.entries(TIER_INFO).map(([code, info]) => (
            <option key={code} value={code}>
              {info.label}
            </option>
          ))}
        </select>
        <button type="button" name="reset-filters" disabled={!query && !filtered}
          className="min-h-11 rounded-md px-2 text-sm font-medium text-success hover:underline disabled:text-muted-foreground disabled:no-underline"
          onClick={() => {
            setQuery("");
            setTier("all");
            setGroupId("all");
            search.current?.focus();
          }}>Сбросить фильтры</button>
      </div>

      <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-4">
        <span role="status" className="text-sm font-medium">Найдено: {total}</span>
        <details className="min-w-0">
          <summary className="cursor-pointer py-2 text-sm text-muted-foreground">Уровни и требования</summary>
          <TierLegend />
        </details>
      </div>

      {total === 0 ? (
        <p className="mt-6 rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground">
          Ничего не найдено. Измените запрос или сбросьте фильтры.
        </p>
      ) : (
        <div className="mt-6 space-y-7">
          {visible.groups.map((group) => (
            <section key={group.id}>
              <h2 className="text-lg font-semibold text-foreground">{group.title} ({group.tools.length})</h2>
              <p className="mt-1 text-xs text-muted-foreground">{group.description}</p>
              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                {group.tools.map((tool) => <TechCard key={tool.id} tool={tool} />)}
              </div>
            </section>
          ))}

          {visible.advanced.length > 0 && (filtered ? (
            <section>
              <h2 className="text-lg font-semibold text-foreground">{advancedTitle}</h2>
              {advancedCards}
            </section>
          ) : (
            <details className="border-t border-border pt-3">
              <summary className="cursor-pointer py-2 text-base font-semibold text-foreground">
                {advancedTitle}
              </summary>
              <p className="mt-2 text-xs text-muted-foreground">
                Специализированный анализ текстов, кластеризация, очистка HTML, логи и новые операции. Они не нужны для большинства ежедневных задач.
              </p>
              {advancedCards}
            </details>
          ))}
        </div>
      )}
    </div>
  );
}
