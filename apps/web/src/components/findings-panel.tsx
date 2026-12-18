"use client";

import { useEffect, useMemo, useState } from "react";
import PageCardLink from "./page-card-link";
import { RULE_LABELS } from "@/lib/audit-labels";

export interface FindingsPanelItem {
  ruleId: string;
  pages: number;
  critical: number;
  warning: number;
  info: number;
  criticalPages: number;
  warningPages: number;
  infoPages: number;
}
type LoadUrls = (rule: string, filter: Filter, offset: number) => Promise<string[]>;

const SEVERITY_ORDER = ["critical", "warning", "info"] as const;
const SEVERITY_LABELS: Record<string, string> = {
  critical: "критичные",
  warning: "предупреждения",
  info: "информационные",
};
const SEVERITY_STYLES: Record<string, string> = {
  critical: "bg-danger/10 text-danger",
  warning: "bg-warning/10 text-warning",
  info: "bg-muted text-muted-foreground",
};

type Filter = "all" | (typeof SEVERITY_ORDER)[number];

const MAX_URLS_PER_GROUP = 20;

function FindingUrls({ projectId, rule, filter, pages, loadUrls }: {
  projectId: string; rule: string; filter: Filter; pages: number; loadUrls: LoadUrls;
}) {
  const [urls, setUrls] = useState<string[]>([]);
  const [pending, setPending] = useState(true);
  const [failed, setFailed] = useState(false);
  const [request, setRequest] = useState({ offset: 0 });
  useEffect(() => {
    let active = true;
    loadUrls(rule, filter, request.offset).then((batch) => {
      if (!active) return;
      if (batch.length === 0) setFailed(true);
      else setUrls((old) => [...old.slice(0, request.offset), ...batch]);
    }).catch(() => {
      if (active) setFailed(true);
    }).finally(() => {
      if (active) setPending(false);
    });
    return () => { active = false; };
  }, [rule, filter, request, loadUrls]);
  return (
    <div className="mt-1 pl-4 text-xs text-muted-foreground">
      <ul className="space-y-1">
        {urls.map((url) => <li key={url} className="wrap-anywhere"><PageCardLink projectId={projectId} url={url} /></li>)}
      </ul>
      {pending && <p role="status">Загружаем страницы…</p>}
      {failed && <p role="alert">Не удалось загрузить страницы.</p>}
      {!pending && urls.length < pages && (
        <button type="button" className="py-2 text-success hover:underline" onClick={() => {
          setFailed(false);
          setPending(true);
          setRequest({ offset: urls.length });
        }}>
          {failed ? "Повторить" : `Показать ещё ${Math.min(MAX_URLS_PER_GROUP, pages - urls.length)}`}
        </button>
      )}
    </div>
  );
}

/**
 * Находки, сгруппированные по правилу: одна строка на правило со счётчиком
 * затронутых страниц и важностью, список страниц раскрывается по клику.
 * Фильтр по важности работает по находкам, счётчики чипов — по всем находкам.
 */
export default function FindingsPanel({ projectId, findings, loadUrls }: {
  projectId: string; findings: FindingsPanelItem[]; loadUrls: LoadUrls;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());

  const counts = useMemo(() => {
    const result = { all: 0, critical: 0, warning: 0, info: 0 };
    for (const finding of findings) {
      for (const level of SEVERITY_ORDER) {
        result[level] += finding[level];
        result.all += finding[level];
      }
    }
    return result;
  }, [findings]);

  const groups = useMemo(() => {
    return findings.filter((f) => filter === "all" || f[filter] > 0).map((f) => ({
      ruleId: f.ruleId,
      label: RULE_LABELS[f.ruleId] ?? f.ruleId,
      severity: filter === "all" ? SEVERITY_ORDER.find((level) => f[level] > 0) ?? "info" : filter,
      count: filter === "all" ? f.critical + f.warning + f.info : f[filter],
      pages: filter === "all" ? f.pages : f[`${filter}Pages`],
    })).sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) ||
      b.count - a.count || a.label.localeCompare(b.label));
  }, [findings, filter]);

  const toggle = (ruleId: string) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(ruleId)) next.delete(ruleId);
      else next.add(ruleId);
      return next;
    });
  };

  const chip = (key: Filter) => {
    const active = filter === key;
    const label = key === "all" ? `все (${counts.all})` : `${SEVERITY_LABELS[key]}: ${counts[key] ?? 0}`;
    return (
      <button
        type="button"
        key={key}
        aria-pressed={active}
        onClick={() => setFilter(key)}
        className={`rounded px-2 py-0.5 text-xs transition ${
          active
            ? "ring-2 ring-success ring-offset-1"
            : "ring-1 ring-transparent hover:ring-border"
        } ${SEVERITY_STYLES[key] ?? "bg-muted text-muted-foreground"}`}
      >
        {label}
      </button>
    );
  };

  return (
    <div>
      <div className="flex flex-wrap gap-2">
        {chip("all")}
        {SEVERITY_ORDER.map((severity) => chip(severity))}
      </div>

      {groups.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">Находок с этой важностью нет.</p>
      ) : (
        <ul className="mt-3 divide-y divide-border">
          {groups.map((group) => {
            const open = expanded.has(group.ruleId);
            return (
              <li key={group.ruleId} className="py-2">
                <button
                  type="button"
                  onClick={() => toggle(group.ruleId)}
                  aria-expanded={open}
                  className="flex w-full items-start justify-between gap-4 text-left"
                >
                  <span className="text-sm text-foreground/90">
                    {group.label}
                    <span className="ml-2 text-xs text-muted-foreground">{group.pages} стр. · находок {group.count}</span>
                  </span>
                  <span
                    className={`shrink-0 rounded px-2 py-0.5 text-xs ${
                      SEVERITY_STYLES[group.severity] ?? "bg-muted text-muted-foreground"
                    }`}
                  >
                    {SEVERITY_LABELS[group.severity] ?? group.severity}
                  </span>
                </button>
                {open && (
                  group.pages > 0 ? <FindingUrls key={filter} projectId={projectId} rule={group.ruleId} filter={filter} pages={group.pages} loadUrls={loadUrls} />
                    : <p className="text-xs text-muted-foreground">У этой проверки нет отдельных URL.</p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
