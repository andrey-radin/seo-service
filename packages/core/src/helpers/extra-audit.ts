/**
 * F-T2-16: статические сигналы a11y / perf / hreflang из HTML.
 *
 * Всё считается по реальному HTML, без рендера и без PSI: контраст (WCAG 1.4.3)
 * и полевые метрики (LCP/CLS/INP из CrUX) статически не проверяются — это
 * пишется в `notes` отчёта, а не выдаётся за проверку.
 *
 * Модуль живёт в helpers, потому что правила (§17.22, gate 5) импортируют
 * ТОЛЬКО helpers.
 */

export interface ExtraImageFacts {
  src: string;
  alt: string | null;
  /** 2.4: `title` — необязательный, но его отсутствие методика просит отметить. */
  title: string | null;
  width: string | null;
  height: string | null;
  /** `loading` как в HTML (`lazy`/`eager`); `null` — атрибута нет. */
  loading: string | null;
  /** Есть `srcset` — адаптивная выдача под разные экраны. */
  hasSrcset: boolean;
}

export interface ExtraFormControlFacts {
  /** `input` | `textarea` | `select`. */
  tag: string;
  type: string | null;
  id: string | null;
  name: string | null;
  /** Есть `aria-label`/`aria-labelledby`, `<label for>`, обёртка `<label>` или `title`. */
  labeled: boolean;
  /** `type=hidden` — скрыт от пользователя, метка не нужна. */
  hidden: boolean;
}

export interface ExtraButtonFacts {
  /** Видимый текст кнопки (без тегов). */
  text: string;
  /** Доступное имя из `aria-label`/`aria-labelledby`/`title`. */
  ariaName: string | null;
}

export interface ExtraIframeFacts {
  src: string | null;
  title: string | null;
  ariaHidden: boolean;
}

export interface ExtraTableFacts {
  /** Сколько `<th>` в таблице. */
  headers: number;
  hasCaption: boolean;
}

export interface ExtraMediaFacts {
  tag: "video" | "audio";
  /** Есть `<track kind="captions">` или `subtitles`. */
  captions: boolean;
}

export interface ExtraFacts {
  /** `lang` на `<html>` (дублирует `PageFacts.lang` для автономных проверок). */
  lang: string | null;
  images: ExtraImageFacts[];
  formControls: ExtraFormControlFacts[];
  buttons: ExtraButtonFacts[];
  iframes: ExtraIframeFacts[];
  tables: ExtraTableFacts[];
  /** Уровни заголовков в порядке документа. */
  headingLevels: number[];
  /** Повторяющиеся `id` (только сами значения, без кратности). */
  duplicateIds: string[];
  /** Сколько элементов с `tabindex` > 0. */
  positiveTabindex: number;
  /** Сколько ссылок без доступного имени. */
  linksWithoutName: number;
  media: ExtraMediaFacts[];
  /** `user-scalable=no` или `maximum-scale=1` в meta viewport. */
  zoomDisabled: boolean;
  /** `<script src>` в `<head>` без `async`/`defer`. */
  renderBlockingScripts: number;
  /** `<link rel=stylesheet>` в `<head>`. */
  stylesheets: number;
  /** `<img>` без `width` или `height` (риск сдвига вёрстки). */
  imagesWithoutDimensions: number;
  /** Есть `<main>` или `role="main"`. */
  hasMain: boolean;
  /** Есть `<nav>` или `role="navigation"`. */
  hasNav: boolean;
  /** Есть ссылка-пропуск навигации (`#main`, `#content` и т.п.). */
  hasSkipLink: boolean;
  /** `<meta http-equiv="refresh">` в head (WCAG 2.2.1). */
  metaRefresh: boolean;
  /**
   * aria-hidden="true" на фокусируемом элементе или на контейнере,
   * внутри которого есть фокусируемые элементы (статическая оценка,
   * без учёта tabindex/role — WCAG 4.1.2).
   */
  ariaHiddenFocusable: number;
  /** Ссылки без рабочего href: `href="#"`, пустой, `javascript:`. */
  emptyLinks: number;
  /** Open Graph / Twitter Card — social-разметка для шаринга. */
  social: {
    ogTitle: string | null;
    ogDescription: string | null;
    ogImage: string | null;
    ogUrl: string | null;
    ogType: string | null;
    twitterCard: string | null;
  };
}

function attr(tag: string, name: string): string | null {
  const pattern = new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, "i");
  const match = pattern.exec(tag);
  return match?.[1] ?? null;
}

function hasAttr(tag: string, name: string): boolean {
  return new RegExp(`\\b${name}\\b`, "i").test(tag);
}

function stripTags(value: string): string {
  return value
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function headOf(html: string): string {
  const match = /<head\b[^>]*>([\s\S]*?)<\/head>/i.exec(html);
  return match?.[1] ?? "";
}

interface Range {
  start: number;
  end: number;
}

function blockRanges(html: string, tag: string): Range[] {
  const ranges: Range[] = [];
  const pattern = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "gi");
  for (const match of html.matchAll(pattern)) {
    const start = match.index ?? 0;
    ranges.push({ start, end: start + match[0].length });
  }
  return ranges;
}

function inside(ranges: readonly Range[], index: number): boolean {
  return ranges.some((range) => index > range.start && index < range.end);
}

const LABELABLE_INPUT_TYPES = new Set([
  "text",
  "email",
  "password",
  "search",
  "tel",
  "url",
  "number",
  "date",
  "datetime-local",
  "month",
  "week",
  "time",
  "color",
  "file",
  "checkbox",
  "radio",
  "range",
]);

/** Проверяет один проход по HTML и собирает сигналы категорий. */
export function extractExtraFacts(html: string): ExtraFacts {
  const head = headOf(html);

  const images: ExtraImageFacts[] = [];
  for (const match of html.matchAll(/<img\b[^>]*>/gi)) {
    const tag = match[0];
    images.push({
      src: attr(tag, "src") ?? "",
      alt: attr(tag, "alt"),
      title: attr(tag, "title"),
      width: attr(tag, "width"),
      height: attr(tag, "height"),
      loading: attr(tag, "loading"),
      hasSrcset: attr(tag, "srcset") !== null,
    });
  }

  const labelFor = new Set<string>();
  for (const match of html.matchAll(/<label\b[^>]*>/gi)) {
    const target = attr(match[0], "for");
    if (target) labelFor.add(target.toLowerCase());
  }
  const labelBlocks = blockRanges(html, "label");

  const formControls: ExtraFormControlFacts[] = [];
  const collectControl = (name: string, fullTag: string, index: number): void => {
    const type = attr(fullTag, "type")?.toLowerCase() ?? null;
    // Метка нужна только labelable-контролам: submit/button/hidden её не требуют.
    if (name === "input" && type !== null && !LABELABLE_INPUT_TYPES.has(type)) return;
    const id = attr(fullTag, "id");
    const hidden = /aria-hidden\s*=\s*["']true["']/i.test(fullTag);
    const labelled =
      attr(fullTag, "aria-label") !== null ||
      attr(fullTag, "aria-labelledby") !== null ||
      attr(fullTag, "title") !== null ||
      (id !== null && labelFor.has(id.toLowerCase())) ||
      inside(labelBlocks, index);
    formControls.push({ tag: name, type, id, name: attr(fullTag, "name"), labeled: labelled, hidden });
  };

  for (const match of html.matchAll(/<input\b[^>]*>/gi)) {
    collectControl("input", match[0], match.index ?? 0);
  }
  for (const match of html.matchAll(/<textarea\b[^>]*>/gi)) {
    collectControl("textarea", match[0], match.index ?? 0);
  }
  for (const match of html.matchAll(/<select\b[^>]*>/gi)) {
    collectControl("select", match[0], match.index ?? 0);
  }

  const buttons: ExtraButtonFacts[] = [];
  for (const match of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)) {
    const tag = `<button${match[1] ?? ""}>`;
    buttons.push({
      text: stripTags(match[2] ?? ""),
      ariaName: attr(tag, "aria-label") ?? attr(tag, "aria-labelledby") ?? attr(tag, "title"),
    });
  }

  const iframes: ExtraIframeFacts[] = [];
  for (const match of html.matchAll(/<iframe\b[^>]*>/gi)) {
    const tag = match[0];
    iframes.push({
      src: attr(tag, "src"),
      title: attr(tag, "title"),
      ariaHidden: /aria-hidden\s*=\s*["']true["']/i.test(tag),
    });
  }

  const tables: ExtraTableFacts[] = [];
  for (const match of html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    const body = match[1] ?? "";
    tables.push({
      headers: [...body.matchAll(/<th\b/gi)].length,
      hasCaption: /<caption\b/i.test(body),
    });
  }

  const headingLevels: number[] = [];
  for (const match of html.matchAll(/<h([1-6])\b/gi)) {
    const level = Number(match[1]);
    if (level >= 1 && level <= 6) headingLevels.push(level);
  }

  const idCounts = new Map<string, number>();
  for (const match of html.matchAll(/\bid\s*=\s*["']([^"']+)["']/gi)) {
    const value = match[1]!.trim();
    if (value.length === 0) continue;
    idCounts.set(value, (idCounts.get(value) ?? 0) + 1);
  }
  const duplicateIds = [...idCounts.entries()]
    .filter(([, count]) => count > 1)
    .map(([value]) => value)
    .sort();

  let positiveTabindex = 0;
  for (const match of html.matchAll(/\btabindex\s*=\s*["']?(-?\d+)/gi)) {
    if (Number(match[1]) > 0) positiveTabindex += 1;
  }

  let linksWithoutName = 0;
  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const tag = `<a${match[1] ?? ""}>`;
    const inner = match[2] ?? "";
    const text = stripTags(inner);
    const imgAlt = [...inner.matchAll(/<img\b[^>]*>/gi)]
      .map((img) => attr(img[0], "alt"))
      .find((alt) => alt !== null && alt.trim().length > 0);
    const named =
      text.length > 0 ||
      imgAlt !== undefined ||
      attr(tag, "aria-label") !== null ||
      attr(tag, "aria-labelledby") !== null ||
      attr(tag, "title") !== null;
    if (!named) linksWithoutName += 1;
  }

  const media: ExtraMediaFacts[] = [];
  for (const tagName of ["video", "audio"] as const) {
    const pattern = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)</${tagName}>`, "gi");
    for (const match of html.matchAll(pattern)) {
      const body = match[1] ?? "";
      media.push({
        tag: tagName,
        captions: /<track\b[^>]*kind\s*=\s*["']?(captions|subtitles)/i.test(body),
      });
    }
  }

  const viewport = [...html.matchAll(/<meta\b[^>]*>/gi)]
    .map((match) => match[0])
    .find((tag) => attr(tag, "name")?.toLowerCase() === "viewport");
  const viewportContent = viewport ? (attr(viewport, "content") ?? "") : "";
  const zoomDisabled =
    /user-scalable\s*=\s*(no|0)/i.test(viewportContent) ||
    /maximum-scale\s*=\s*1(\.0+)?(?![.\d])/i.test(viewportContent);

  let renderBlockingScripts = 0;
  for (const match of head.matchAll(/<script\b[^>]*>/gi)) {
    const tag = match[0];
    if (attr(tag, "src") === null) continue;
    if (hasAttr(tag, "async") || hasAttr(tag, "defer") || attr(tag, "type")?.toLowerCase() === "module") continue;
    renderBlockingScripts += 1;
  }
  let stylesheets = 0;
  for (const match of head.matchAll(/<link\b[^>]*>/gi)) {
    if (attr(match[0], "rel")?.toLowerCase() === "stylesheet") stylesheets += 1;
  }

  const hasMain = /<main\b/i.test(html) || /role\s*=\s*["']main["']/i.test(html);
  const hasNav = /<nav\b/i.test(html) || /role\s*=\s*["']navigation["']/i.test(html);
  const hasSkipLink = [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)].some((match) => {
    const href = attr(`<a${match[1] ?? ""}>`, "href") ?? "";
    if (!/^#(main|content|skip|main-content|content-start)$/i.test(href)) return false;
    return stripTags(match[2] ?? "").length > 0;
  });

  let emptyLinks = 0;
  for (const match of html.matchAll(/<a\b([^>]*)>/gi)) {
    const tag = `<a${match[1] ?? ""}>`;
    const href = attr(tag, "href");
    if (href === null || href.trim() === "" || href.trim() === "#" || /^javascript:/i.test(href.trim())) {
      emptyLinks += 1;
    }
  }

  const metaRefresh = [...head.matchAll(/<meta\b[^>]*>/gi)].some(
    (match) => attr(match[0], "http-equiv")?.toLowerCase() === "refresh",
  );

  // aria-hidden="true": фокусируемый сам элемент или контейнер с фокусируемым внутри.
  const FOCUSABLE_TAG = /<(a\b[^>]*\bhref|button\b|input\b(?![^>]*type\s*=\s*["']?hidden)|select\b|textarea\b|iframe\b|object\b|embed\b)/i;
  const CONTAINER_TAGS = /^(div|section|span|ul|ol|nav|header|footer|main|aside|form|li|p|h[1-6]|td|th)$/i;
  let ariaHiddenFocusable = 0;
  for (const match of html.matchAll(/<([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/gi)) {
    const tagName = match[1]!.toLowerCase();
    const attrs = match[2] ?? "";
    if (!/\baria-hidden\s*=\s*["']?true/i.test(attrs)) continue;
    const tag = `<${tagName}${attrs}>`;
    const isFocusableSelf =
      FOCUSABLE_TAG.test(tag) ||
      (/\btabindex\s*=\s*["']?-?\d+/i.test(attrs) && !/tabindex\s*=\s*["']?-1/i.test(attrs));
    if (isFocusableSelf) {
      ariaHiddenFocusable += 1;
      continue;
    }
    if (CONTAINER_TAGS.test(tagName)) {
      const closeIdx = html.toLowerCase().indexOf(`</${tagName}>`, (match.index ?? 0) + match[0].length);
      if (closeIdx === -1) continue;
      const inner = html.slice((match.index ?? 0) + match[0].length, closeIdx);
      if (FOCUSABLE_TAG.test(inner)) ariaHiddenFocusable += 1;
    }
  }

  const socialMeta = new Map<string, string>();
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = match[0];
    const key = (attr(tag, "property") ?? attr(tag, "name"))?.toLowerCase();
    const content = attr(tag, "content");
    if (key && content && (key.startsWith("og:") || key.startsWith("twitter:"))) {
      socialMeta.set(key, content);
    }
  }

  return {
    lang: /<html\b[^>]*\blang\s*=\s*["']([^"']+)["']/i.exec(html)?.[1] ?? null,
    images,
    formControls,
    buttons,
    iframes,
    tables,
    headingLevels,
    duplicateIds,
    positiveTabindex,
    linksWithoutName,
    media,
    zoomDisabled,
    renderBlockingScripts,
    stylesheets,
    imagesWithoutDimensions: images.filter((image) => !image.width || !image.height).length,
    hasMain,
    hasNav,
    hasSkipLink,
    metaRefresh,
    ariaHiddenFocusable,
    emptyLinks,
    social: {
      ogTitle: socialMeta.get("og:title") ?? null,
      ogDescription: socialMeta.get("og:description") ?? null,
      ogImage: socialMeta.get("og:image") ?? null,
      ogUrl: socialMeta.get("og:url") ?? null,
      ogType: socialMeta.get("og:type") ?? null,
      twitterCard: socialMeta.get("twitter:card") ?? null,
    },
  };
}
