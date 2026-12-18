import type { RuleDefinition } from "../rules/types";
import { a11yAriaHiddenFocus } from "../rules/a11y-aria-hidden-focus";
import { a11yButtonNameMissing } from "../rules/a11y-button-name-missing";
import { a11yDuplicateId } from "../rules/a11y-duplicate-id";
import { a11yFormLabelMissing } from "../rules/a11y-form-label-missing";
import { a11yHeadingOrderSkip } from "../rules/a11y-heading-order-skip";
import { a11yHtmlLangMissing } from "../rules/a11y-html-lang-missing";
import { a11yIframeAriaHidden } from "../rules/a11y-iframe-aria-hidden";
import { a11yIframeTitleMissing } from "../rules/a11y-iframe-title-missing";
import { a11yImgAltMissing } from "../rules/a11y-img-alt-missing";
import { a11yMetaRefresh } from "../rules/a11y-meta-refresh";
import { a11yEmptyLink } from "../rules/a11y-empty-link";
import { a11yLandmarkMissing } from "../rules/a11y-landmark-missing";
import { a11yLinkNameMissing } from "../rules/a11y-link-name-missing";
import { a11yMediaCaptionsMissing } from "../rules/a11y-media-captions-missing";
import { a11yPositiveTabindex } from "../rules/a11y-positive-tabindex";
import { a11ySkipLinkMissing } from "../rules/a11y-skip-link-missing";
import { a11yTableHeaderMissing } from "../rules/a11y-table-header-missing";
import { a11yViewportZoomDisabled } from "../rules/a11y-viewport-zoom-disabled";
import { hreflangHrefRelative } from "../rules/hreflang-href-relative";
import { hreflangLangInvalid } from "../rules/hreflang-lang-invalid";
import { hreflangReciprocalMissing } from "../rules/hreflang-reciprocal-missing";
import { hreflangSelfMissing } from "../rules/hreflang-self-missing";
import { imgLazyMissing } from "../rules/img-lazy-missing";
import { imgLegacyFormat } from "../rules/img-legacy-format";
import { imgTitleMissing } from "../rules/img-title-missing";
import { outlinkExternalMany } from "../rules/outlink-external-many";
import { outlinkNofollowMissing } from "../rules/outlink-nofollow-missing";
import { perfHtmlTooLarge } from "../rules/perf-html-too-large";
import { perfImgDimensionsMissing } from "../rules/perf-img-dimensions-missing";
import { perfRenderBlocking } from "../rules/perf-render-blocking";
import { perfTtfbSlow } from "../rules/perf-ttfb-slow";
import { semanticNearDuplicate } from "../rules/semantic-near-duplicate";
import { socialOgMissing } from "../rules/social-og-missing";
import { socialOgUrlMismatch } from "../rules/social-og-url-mismatch";
import { socialTwitterCardMissing } from "../rules/social-twitter-card-missing";

/**
 * F-T2-16: доп. аудит-категории (§17.22 — те же правила-модули, тот же
 * rules-manifest, но отдельный реестр).
 *
 * Почему отдельно от `RULES`: набор SEO-правил участвует в SEO-скоре и в
 * крауле, а a11y/perf/hreflang/images/outlinks считаются только по запросу и
 * по evidence конкретного прогона. Смешав их, мы бы поменяли скор у всех
 * старых прогонов.
 */

export const EXTRA_CATEGORIES = ["a11y", "perf", "hreflang", "images", "outlinks", "social", "semantic"] as const;
export type ExtraCategory = (typeof EXTRA_CATEGORIES)[number];

export interface ExtraRuleEntry {
  rule: RuleDefinition;
  category: ExtraCategory;
}

export const EXTRA_RULES: readonly ExtraRuleEntry[] = (
  [
    { rule: a11yHtmlLangMissing, category: "a11y" },
    { rule: a11yImgAltMissing, category: "a11y" },
    { rule: a11yLinkNameMissing, category: "a11y" },
    { rule: a11yButtonNameMissing, category: "a11y" },
    { rule: a11yFormLabelMissing, category: "a11y" },
    { rule: a11yIframeTitleMissing, category: "a11y" },
    { rule: a11yHeadingOrderSkip, category: "a11y" },
    { rule: a11yDuplicateId, category: "a11y" },
    { rule: a11yPositiveTabindex, category: "a11y" },
    { rule: a11yLandmarkMissing, category: "a11y" },
    { rule: a11yTableHeaderMissing, category: "a11y" },
    { rule: a11yMediaCaptionsMissing, category: "a11y" },
    { rule: a11ySkipLinkMissing, category: "a11y" },
    { rule: a11yViewportZoomDisabled, category: "a11y" },
    { rule: a11yMetaRefresh, category: "a11y" },
    { rule: a11yEmptyLink, category: "a11y" },
    { rule: a11yIframeAriaHidden, category: "a11y" },
    { rule: a11yAriaHiddenFocus, category: "a11y" },
    { rule: perfTtfbSlow, category: "perf" },
    { rule: perfHtmlTooLarge, category: "perf" },
    { rule: perfRenderBlocking, category: "perf" },
    { rule: perfImgDimensionsMissing, category: "perf" },
    { rule: hreflangSelfMissing, category: "hreflang" },
    { rule: hreflangLangInvalid, category: "hreflang" },
    { rule: hreflangHrefRelative, category: "hreflang" },
    { rule: hreflangReciprocalMissing, category: "hreflang" },
    { rule: imgTitleMissing, category: "images" },
    { rule: imgLegacyFormat, category: "images" },
    { rule: imgLazyMissing, category: "images" },
    { rule: outlinkNofollowMissing, category: "outlinks" },
    { rule: outlinkExternalMany, category: "outlinks" },
    { rule: socialOgMissing, category: "social" },
    { rule: socialOgUrlMismatch, category: "social" },
    { rule: socialTwitterCardMissing, category: "social" },
    { rule: semanticNearDuplicate, category: "semantic" },
  ] satisfies ExtraRuleEntry[]
).sort((left, right) => left.rule.id.localeCompare(right.rule.id));

export function extraRulesFor(categories: readonly ExtraCategory[]): ExtraRuleEntry[] {
  const allowed = new Set(categories);
  return EXTRA_RULES.filter((entry) => allowed.has(entry.category));
}

export function categoryRuleIds(categories: readonly ExtraCategory[]): string[] {
  return extraRulesFor(categories).map((entry) => entry.rule.id);
}

/**
 * Что категория честно НЕ проверяет. Пишется в `manifest.extraAudit.notes`,
 * чтобы отчёт не выглядел полнее, чем он есть.
 */
export const EXTRA_CATEGORY_LIMITS: Readonly<Record<ExtraCategory, string[]>> = {
  a11y: [
    "контраст (WCAG 1.4.3) не проверяется: нужен рендер и вычисленные стили",
    "фокус-ловушки, тайминги и живой порядок фокуса статически не проверяются",
  ],
  perf: [
    "полевые метрики (LCP/CLS/INP из CrUX) не проверяются: нужен PSI-ключ",
    "проверка статическая, по HTML и TTFB реального ответа",
  ],
  hreflang: [
    "взаимность hreflang проверяется только внутри множества страниц прогона: цели вне краула не проверяются",
    "x-default не требует обратной ссылки: это указатель на страницу по умолчанию, а не языковая версия",
    "региональные поддомены не сверяются с SERP",
  ],
  images: [
    "вес файла и реальный формат содержимого не измеряются: изображения не скачиваются",
    "реальное разрешение не сверяется с отображением: файл не скачивается, CSS-размеры не вычисляются",
    "сквозные изображения (логотип/шапка) не выделяются: нет контекста повторяемости по сайту",
  ],
  outlinks: [
    "«свои ресурсы компании» не определяются автоматически: нужен список доменов проекта",
    "сквозные ссылки в футере/шапке не выделяются: нужен агрегат по всем страницам прогона",
    "счётчики и аналитика исключены из проверки: их ссылки не являются контентом",
    "открытость ссылки для индексации проверяется по rel (nofollow/sponsored/ugc) и не гадает о смысле ссылки",
  ],
  social: [
    "фактическое отображение превью при шаринге не проверяется: нужен рендер/внешний валидатор",
    "валидность og:image URL и twitter:card-тип не проверяются: нужен fetch изображения и API платформ",
    "соответствие og:*-контента странице проверяется только по наличию полей, не по смыслу",
  ],
  semantic: [
    "находки semantic_near_duplicate производит обработчик semantic_similarity, а не extra_audit: per-page evaluate всегда пуст",
    "близость считается по title+description+началу текста: страницы с разной версткой, но одним смыслом могут не попасть в кластер",
    "порог cosine настраивается (SEMANTIC_SIMILARITY_THRESHOLD); кластеры — union-find, без учёта интентов запросов",
  ],
};
