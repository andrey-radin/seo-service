"use client";

import { useMemo, useState } from "react";

export interface FindingsPanelItem {
  id: string;
  ruleId: string;
  severity: string;
  url: string | null;
}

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

interface FindingGroup {
  ruleId: string;
  label: string;
  /** Максимальная важность среди находок правила. */
  severity: string;
  /** Сколько находок (строк) в группе. */
  count: number;
  urls: string[];
}

function severityIndex(severity: string): number {
  const index = SEVERITY_ORDER.indexOf(severity as never);
  return index === -1 ? SEVERITY_ORDER.length : index;
}

function groupFindings(findings: readonly FindingsPanelItem[]): FindingGroup[] {
  const byRule = new Map<string, FindingGroup>();
  for (const finding of findings) {
    const group = byRule.get(finding.ruleId);
    if (group === undefined) {
      byRule.set(finding.ruleId, {
        ruleId: finding.ruleId,
        label: RULE_LABELS[finding.ruleId] ?? finding.ruleId,
        severity: finding.severity,
        count: 1,
        urls: finding.url ? [finding.url] : [],
      });
      continue;
    }
    group.count += 1;
    if (severityIndex(finding.severity) < severityIndex(group.severity)) {
      group.severity = finding.severity;
    }
    if (finding.url && !group.urls.includes(finding.url)) group.urls.push(finding.url);
  }
  return [...byRule.values()].sort(
    (left, right) =>
      severityIndex(left.severity) - severityIndex(right.severity) ||
      right.count - left.count ||
      left.label.localeCompare(right.label),
  );
}

/**
 * Находки, сгруппированные по правилу: одна строка на правило со счётчиком
 * затронутых страниц и важностью, список страниц раскрывается по клику.
 * Фильтр по важности работает по находкам, счётчики чипов — по всем находкам.
 */
export default function FindingsPanel({ findings }: { findings: FindingsPanelItem[] }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());

  const counts = useMemo(() => {
    const result: Record<string, number> = { all: findings.length };
    for (const finding of findings) {
      result[finding.severity] = (result[finding.severity] ?? 0) + 1;
    }
    return result;
  }, [findings]);

  const groups = useMemo(() => {
    const list = filter === "all" ? findings : findings.filter((f) => f.severity === filter);
    return groupFindings(list);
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
            const hidden = group.urls.length - MAX_URLS_PER_GROUP;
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
                    <span className="ml-2 text-xs text-muted-foreground">{group.count} стр.</span>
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
                  <>
                    <ul className="mt-1 space-y-1 pl-4">
                      {group.urls.slice(0, MAX_URLS_PER_GROUP).map((url) => (
                        <li key={url} className="break-all text-xs text-muted-foreground">
                          {url}
                        </li>
                      ))}
                    </ul>
                    {hidden > 0 && (
                      <p className="mt-1 pl-4 text-xs text-muted-foreground">
                        и ещё {hidden} — полный список в отчёте запуска
                      </p>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Человекочитаемые названия правил для UI (идентификаторы — внутренняя деталь). */
const RULE_LABELS: Record<string, string> = {
  title_missing: "Отсутствует Title",
  title_length: "Неоптимальная длина Title",
  description_missing: "Отсутствует Description",
  description_length: "Неоптимальная длина Description",
  h1_missing: "Отсутствует H1",
  h1_multiple: "Несколько H1 на странице",
  canonical_missing: "Отсутствует canonical",
  canonical_duplicate: "Дубликаты canonical",
  hreflang_self_missing: "Нет self-hreflang",
  hreflang_lang_invalid: "Неверный код языка в hreflang",
  hreflang_href_relative: "Относительная ссылка в hreflang",
  noindex_present: "Страница закрыта noindex",
  https_missing: "Страница не по HTTPS",
  http_status_error: "Ошибка кода ответа (4xx/5xx)",
  thin_content: "Мало контента на странице",
  schema_missing: "Отсутствует разметка Schema.org",
  schema_missing_properties: "В разметке не хватает обязательных полей",
  schema_invalid_jsonld: "Некорректная JSON-LD разметка",
  word_count: "Мало слов на странице",
  perf_ttfb_slow: "Медленный TTFB",
  perf_render_blocking: "Блокирующие рендеринг ресурсы",
  perf_html_too_large: "HTML-страница слишком большая",
  perf_img_dimensions_missing: "У изображений нет размеров",
  img_alt_missing: "У изображения нет alt",
  img_title_missing: "У изображения нет title",
  img_legacy_format: "Изображение в устаревшем формате",
  img_lazy_missing: "Изображение без lazy-loading",
  outlink_nofollow_missing: "Внешние ссылки без nofollow",
  outlink_external_many: "Много внешних ссылок",
  a11y_html_lang_missing: "Не задан язык страницы (lang)",
  a11y_img_alt_missing: "Доступность: нет alt у изображений",
  a11y_button_name_missing: "Доступность: у кнопок нет названия",
  a11y_heading_order_skip: "Доступность: пропущен уровень заголовков",
  a11y_landmark_missing: "Доступность: нет landmark-разметки",
  a11y_link_name_missing: "Доступность: у ссылки нет текста",
  a11y_media_captions_missing: "Доступность: у медиа нет субтитров",
  a11y_iframe_title_missing: "Доступность: у iframe нет title",
  a11y_positive_tabindex: "Доступность: положительный tabindex",
  a11y_duplicate_id: "Доступность: дубли id на странице",
  a11y_form_label_missing: "Доступность: у поля формы нет label",
  a11y_skip_link_missing: "Доступность: нет ссылки пропуска",
  a11y_table_header_missing: "Доступность: нет заголовков таблицы",
  a11y_viewport_zoom_disabled: "Доступность: запрещён зум",
  a11y_meta_refresh: "Доступность: автообновление страницы (meta refresh)",
  a11y_empty_link: "Доступность: ссылка без текста или названия",
  a11y_aria_hidden_focus: "Доступность: фокус попадает в скрытый блок (aria-hidden)",
  a11y_iframe_aria_hidden: "Доступность: iframe скрыт, но доступен для фокуса",
  hreflang_reciprocal_missing: "hreflang: целевая страница не ссылается обратно",
  semantic_near_duplicate: "Почти дубликат по смыслу",
  social_og_missing: "Соцсети и мессенджеры: нет Open Graph разметки",
  social_og_url_mismatch: "Open Graph: og:url не совпадает с адресом страницы",
  social_twitter_card_missing: "Соцсети: нет Twitter Card разметки",
};
