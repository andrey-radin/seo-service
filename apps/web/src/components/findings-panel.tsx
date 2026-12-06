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
  critical: "bg-red-500/10 text-red-400",
  warning: "bg-amber-500/10 text-amber-300",
  info: "bg-muted text-muted-foreground",
};

type Filter = "all" | (typeof SEVERITY_ORDER)[number];

/**
 * Список находок с фильтром по важности (клик по счётчику) и полным списком.
 * «Показать все» раскрывает все находки вместо первых 15.
 */
export default function FindingsPanel({ findings }: { findings: FindingsPanelItem[] }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [showAll, setShowAll] = useState(false);

  const counts = useMemo(() => {
    const result: Record<string, number> = { all: findings.length };
    for (const finding of findings) {
      result[finding.severity] = (result[finding.severity] ?? 0) + 1;
    }
    return result;
  }, [findings]);

  const filtered = useMemo(() => {
    const list = filter === "all" ? findings : findings.filter((f) => f.severity === filter);
    return [...list].sort(
      (a, b) =>
        SEVERITY_ORDER.indexOf(a.severity as never) - SEVERITY_ORDER.indexOf(b.severity as never),
    );
  }, [findings, filter]);

  const visible = showAll ? filtered : filtered.slice(0, 15);

  const chip = (key: Filter) => {
    const active = filter === key;
    const label = key === "all" ? `все (${counts.all})` : `${SEVERITY_LABELS[key]}: ${counts[key] ?? 0}`;
    return (
      <button
        type="button"
        key={key}
        onClick={() => {
          setFilter(key);
          setShowAll(false);
        }}
        className={`rounded px-2 py-0.5 text-xs transition ${
          active
            ? "ring-2 ring-emerald-400 ring-offset-1"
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

      {filtered.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">Находок с этой важностью нет.</p>
      ) : (
        <ul className="mt-3 divide-y divide-border">
          {visible.map((finding) => (
            <li key={finding.id} className="flex items-start justify-between gap-4 py-2">
              <div>
                <div className="text-sm text-foreground/90">
                  {RULE_LABELS[finding.ruleId] ?? finding.ruleId}
                </div>
                {finding.url && (
                  <div className="mt-1 break-all text-xs text-muted-foreground">{finding.url}</div>
                )}
              </div>
              <span
                className={`shrink-0 rounded px-2 py-0.5 text-xs ${
                  SEVERITY_STYLES[finding.severity] ?? "bg-muted text-muted-foreground"
                }`}
              >
                {SEVERITY_LABELS[finding.severity] ?? finding.severity}
              </span>
            </li>
          ))}
        </ul>
      )}

      {filtered.length > 15 && (
        <button
          type="button"
          onClick={() => setShowAll((value) => !value)}
          className="mt-2 text-xs font-medium text-emerald-400 hover:underline"
        >
          {showAll
            ? `Свернуть (первый 15)`
            : `Показать все ${filtered.length}${filter === "all" ? "" : ` · ${SEVERITY_LABELS[filter]}`}`}
        </button>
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
