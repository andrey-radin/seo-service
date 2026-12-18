/**
 * F-T2-13 «Визуальный HTML-редактор» (§15, sanitize whitelist).
 *
 * Задача — не «пропустить всё, что похоже на HTML», а выдать ровно тот HTML,
 * который разрешён: whitelist тегов и атрибутов, без обработчиков событий, без
 * `javascript:`/`data:` URL и без блоков, которые браузер исполняет
 * (`script`, `style`, `iframe`, `svg`, `math`). Такой результат можно вставлять
 * в редактор и в шаблон страницы, не полагаясь на повторную проверку.
 *
 * Разбор потоковый: вход может быть фрагментом из Word (комментарии
 * `<!--StartFragment-->`, теги `<o:p>`, атрибуты `class=MsoNormal`), поэтому
 * неизвестные теги разворачиваются (контент сохраняется), а опасные —
 * удаляются вместе с содержимым. Регулярка `<[^>]+>` для этого не годится:
 * она ломается на `>` внутри кавычек и на незакрытых тегах.
 *
 * Всё, что выброшено, считается и попадает в отчёт: «очищено» без числа
 * удалённого — это молчание, а не результат.
 */

export interface SanitizeCount {
  name: string;
  count: number;
}

export interface SanitizeResult {
  html: string;
  text: string;
  changed: boolean;
  /** Теги вне whitelist (развёрнуты) и опасные блоки (удалены с контентом). */
  removedTags: SanitizeCount[];
  /** Атрибуты вне whitelist: `onclick`, `style`, `class` и т.п. */
  removedAttributes: SanitizeCount[];
  /** URL с запрещённой схемой — значения, а не просто счётчик. */
  blockedUrls: string[];
  notes: string[];
}

export interface SanitizeOptions {
  /** Сколько заблокированных URL хранить в отчёте (остальные только считаются). */
  maxBlockedUrls?: number;
}

const DEFAULT_MAX_BLOCKED_URLS = 20;

/** Теги, которые остаются в результате. */
const ALLOWED_TAGS: ReadonlySet<string> = new Set([
  "a", "abbr", "address", "article", "aside", "b", "blockquote", "br", "caption",
  "cite", "code", "col", "colgroup", "dd", "del", "details", "dfn", "div", "dl",
  "dt", "em", "figcaption", "figure", "footer", "h1", "h2", "h3", "h4", "h5",
  "h6", "header", "hr", "i", "img", "ins", "kbd", "li", "main", "mark", "nav",
  "ol", "p", "pre", "q", "s", "samp", "section", "small", "span", "strike",
  "strong", "sub", "summary", "sup", "table", "tbody", "td", "tfoot", "th",
  "thead", "time", "tr", "u", "ul", "var", "wbr",
]);

/**
 * Опасные и служебные блоки: удаляются вместе с содержимым. `svg`/`math`
 * попадают сюда не из вредности — внутри них живут собственные обработчики и
 * `xlink:href`, которые whitelist атрибутов не покрывает.
 */
const DROP_WITH_CONTENT: ReadonlySet<string> = new Set([
  "applet", "audio", "base", "button", "canvas", "embed", "frame", "frameset",
  "head", "iframe", "input", "link", "math", "meta", "noscript", "object",
  "option", "param", "script", "select", "source", "style", "svg", "template",
  "textarea", "title", "track", "video",
]);

const VOID_TAGS: ReadonlySet<string> = new Set(["br", "col", "hr", "img", "wbr"]);

/** Атрибуты, общие для всех тегов. */
const GLOBAL_ATTRS: ReadonlySet<string> = new Set(["id", "title", "lang", "dir", "role"]);

/** Атрибуты конкретных тегов; `aria-*` разрешены отдельно. */
const TAG_ATTRS: Readonly<Record<string, readonly string[]>> = {
  a: ["href", "target", "rel", "name"],
  img: ["src", "alt", "width", "height", "loading"],
  td: ["colspan", "rowspan", "headers", "scope"],
  th: ["colspan", "rowspan", "headers", "scope"],
  ol: ["start", "reversed", "type"],
  li: ["value"],
  time: ["datetime"],
  blockquote: ["cite"],
  q: ["cite"],
  del: ["cite", "datetime"],
  ins: ["cite", "datetime"],
  col: ["span"],
  colgroup: ["span"],
  table: ["summary"],
  details: ["open"],
};

const URL_ATTRS: ReadonlySet<string> = new Set(["href", "src", "cite"]);

const NUMERIC_ATTRS: ReadonlySet<string> = new Set([
  "width", "height", "colspan", "rowspan", "span", "start", "value",
]);

const SAFE_SCHEMES: ReadonlySet<string> = new Set(["http", "https", "mailto", "tel", "ftp"]);

const TARGET_VALUES: ReadonlySet<string> = new Set(["_blank", "_self", "_parent", "_top"]);

/** Неявные закрытия: `<p>` внутри `<p>` и `<li>` внутри списка — норма HTML. */
const IMPLICIT_CLOSE: Readonly<Record<string, readonly string[]>> = {
  p: ["p"],
  li: ["li"],
  dt: ["dt", "dd"],
  dd: ["dt", "dd"],
  td: ["td", "th"],
  th: ["td", "th"],
  tr: ["td", "th", "tr"],
  thead: ["td", "th", "tr", "thead", "tbody", "tfoot"],
  tbody: ["td", "th", "tr", "thead", "tbody", "tfoot"],
  tfoot: ["td", "th", "tr", "thead", "tbody", "tfoot"],
  option: ["option"],
};

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  "#39": "'",
};

function codePointToChar(code: number): string {
  if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return "";
  if (code >= 0xd800 && code <= 0xdfff) return "";
  return String.fromCodePoint(code);
}

/** Раскрывает сущности, чтобы `&#106;avascript:` не проскочил проверку схемы. */
export function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]{1,6});?/gi, (_match, hex: string) =>
      codePointToChar(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d{1,7});?/g, (_match, dec: string) => codePointToChar(Number(dec)))
    .replace(/&([a-z]+|#39);?/gi, (match, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? match);
}

function escapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

interface TagToken {
  name: string;
  attributes: { name: string; value: string }[];
  selfClosing: boolean;
  end: number;
}

function findTagEnd(html: string, start: number): number {
  let quote: string | null = null;
  for (let index = start; index < html.length; index += 1) {
    const char = html[index];
    if (quote !== null) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === ">") return index;
  }
  return -1;
}

const ATTRIBUTE_PATTERN = /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function parseAttributes(source: string): { name: string; value: string }[] {
  const result: { name: string; value: string }[] = [];
  for (const match of source.matchAll(ATTRIBUTE_PATTERN)) {
    const name = (match[1] ?? "").toLowerCase();
    if (!name) continue;
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    result.push({ name, value });
  }
  return result;
}

function parseStartTag(html: string, start: number, end: number): TagToken | null {
  const raw = html.slice(start + 1, end);
  const selfClosing = /\/\s*$/.test(raw);
  const body = selfClosing ? raw.replace(/\/\s*$/, "") : raw;
  const nameMatch = /^([a-zA-Z][a-zA-Z0-9:-]*)/.exec(body);
  if (!nameMatch) return null;
  const name = (nameMatch[1] ?? "").toLowerCase();
  return {
    name,
    attributes: parseAttributes(body.slice(nameMatch[0].length)),
    selfClosing,
    end,
  };
}

function skipElementContent(html: string, from: number, name: string): number {
  const pattern = new RegExp(`<(/?)${name}\\b[^>]*>`, "gi");
  pattern.lastIndex = from;
  let depth = 1;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html)) !== null) {
    if (match[1] === "/") {
      depth -= 1;
      if (depth === 0) return pattern.lastIndex;
    } else if (!match[0].endsWith("/>")) {
      depth += 1;
    }
  }
  return html.length;
}

/** Проверяет схему и нормализует значение URL-атрибута. */
function cleanUrl(raw: string): { value: string | null; blocked: boolean } {
  const decoded = decodeHtmlEntities(raw).trim();
  // Управляющие символы и пробелы внутри схемы (`java\tscript:`) браузер
  // игнорирует — значит, и мы обязаны проверять строку без них.
  const probe = [...decoded]
    .filter((char) => {
      const code = char.charCodeAt(0);
      return code > 0x20 && code !== 0x7f;
    })
    .join("")
    .toLowerCase();
  const scheme = /^([a-z][a-z0-9+.-]*):/.exec(probe)?.[1];
  if (scheme !== undefined && !SAFE_SCHEMES.has(scheme)) {
    return { value: null, blocked: true };
  }
  return { value: decoded, blocked: false };
}

function attributeAllowed(tag: string, name: string): boolean {
  if (GLOBAL_ATTRS.has(name)) return true;
  if (name.startsWith("aria-") && name.length > 5) return true;
  return (TAG_ATTRS[tag] ?? []).includes(name);
}

class Counters {
  readonly tags = new Map<string, number>();
  readonly attributes = new Map<string, number>();
  readonly blockedUrls: string[] = [];
  blockedUrlCount = 0;

  addTag(name: string): void {
    this.tags.set(name, (this.tags.get(name) ?? 0) + 1);
  }

  addAttribute(name: string): void {
    this.attributes.set(name, (this.attributes.get(name) ?? 0) + 1);
  }

  addBlockedUrl(value: string, limit: number): void {
    this.blockedUrlCount += 1;
    if (this.blockedUrls.length < limit && !this.blockedUrls.includes(value)) {
      this.blockedUrls.push(value);
    }
  }

  toCounts(map: Map<string, number>): SanitizeCount[] {
    return [...map.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((left, right) => right.count - left.count || left.name.localeCompare(right.name));
  }
}

/**
 * Чистит HTML по whitelist. Идемпотентен: `sanitizeHtml(sanitizeHtml(x).html)`
 * даёт тот же результат и не находит новых удалений.
 */
export function sanitizeHtml(input: string, options: SanitizeOptions = {}): SanitizeResult {
  const maxBlockedUrls = options.maxBlockedUrls ?? DEFAULT_MAX_BLOCKED_URLS;
  const counters = new Counters();
  const open: string[] = [];
  const out: string[] = [];
  let index = 0;
  let droppedBlocks = 0;

  const closeTop = (): void => {
    const name = open.pop();
    if (name !== undefined) out.push(`</${name}>`);
  };

  while (index < input.length) {
    const char = input[index];
    if (char !== "<") {
      const next = input.indexOf("<", index);
      const stop = next === -1 ? input.length : next;
      // Раскрываем сущности и экранируем заново: `&amp;lt;` и `&#60;` должны
      // дать один и тот же `&lt;`, а не удвоенное экранирование.
      out.push(escapeText(decodeHtmlEntities(input.slice(index, stop))));
      index = stop;
      continue;
    }

    // Комментарии, doctype и processing instructions не переносим.
    if (input.startsWith("<!--", index)) {
      const end = input.indexOf("-->", index + 4);
      index = end === -1 ? input.length : end + 3;
      continue;
    }
    if (input.startsWith("<!", index) || input.startsWith("<?", index)) {
      const end = input.indexOf(">", index);
      index = end === -1 ? input.length : end + 1;
      continue;
    }

    // Закрывающий тег.
    if (input.startsWith("</", index)) {
      const end = findTagEnd(input, index);
      if (end === -1) {
        out.push("&lt;");
        index += 1;
        continue;
      }
      const name = /^<\/([a-zA-Z][a-zA-Z0-9:-]*)/.exec(input.slice(index, end + 1))?.[1]?.toLowerCase();
      index = end + 1;
      if (name === undefined) continue;
      const position = open.lastIndexOf(name);
      if (position === -1) {
        if (!ALLOWED_TAGS.has(name)) counters.addTag(name);
        continue;
      }
      while (open.length > position) closeTop();
      continue;
    }

    // Начало тега: `<` за которым не буква — это текст («5 < 6»).
    if (!/[a-zA-Z]/.test(input[index + 1] ?? "")) {
      out.push("&lt;");
      index += 1;
      continue;
    }

    const end = findTagEnd(input, index);
    if (end === -1) {
      out.push(escapeText(input.slice(index)));
      break;
    }
    const token = parseStartTag(input, index, end);
    index = end + 1;
    if (token === null) continue;

    if (DROP_WITH_CONTENT.has(token.name)) {
      counters.addTag(token.name);
      droppedBlocks += 1;
      index = token.selfClosing ? index : skipElementContent(input, index, token.name);
      continue;
    }

    if (!ALLOWED_TAGS.has(token.name)) {
      // Неизвестный тег разворачиваем: содержимое остаётся, оболочка — нет.
      counters.addTag(token.name);
      continue;
    }

    const implicit = IMPLICIT_CLOSE[token.name] ?? [];
    while (open.length > 0 && implicit.includes(open[open.length - 1] ?? "")) closeTop();

    const attributes: string[] = [];
    for (const attribute of token.attributes) {
      if (!attributeAllowed(token.name, attribute.name)) {
        counters.addAttribute(attribute.name);
        continue;
      }
      if (attribute.name === "target") {
        if (!TARGET_VALUES.has(attribute.value.toLowerCase())) {
          counters.addAttribute("target");
          continue;
        }
      }
      if (NUMERIC_ATTRS.has(attribute.name) && !/^\d{1,5}$/.test(attribute.value.trim())) {
        counters.addAttribute(attribute.name);
        continue;
      }
      if (URL_ATTRS.has(attribute.name)) {
        const cleaned = cleanUrl(attribute.value);
        if (cleaned.blocked) counters.addBlockedUrl(attribute.value, maxBlockedUrls);
        if (cleaned.value === null) {
          counters.addAttribute(attribute.name);
          continue;
        }
        attributes.push(`${attribute.name}="${escapeAttribute(cleaned.value)}"`);
        continue;
      }
      attributes.push(`${attribute.name}="${escapeAttribute(decodeHtmlEntities(attribute.value))}"`);
    }

    const rendered = attributes.length > 0 ? ` ${attributes.join(" ")}` : "";
    if (VOID_TAGS.has(token.name)) {
      out.push(`<${token.name}${rendered}>`);
    } else if (token.selfClosing) {
      out.push(`<${token.name}${rendered}></${token.name}>`);
    } else {
      out.push(`<${token.name}${rendered}>`);
      open.push(token.name);
    }
  }

  while (open.length > 0) closeTop();

  const html = out.join("");
  const notes: string[] = [];
  const removedTags = counters.toCounts(counters.tags);
  const removedAttributes = counters.toCounts(counters.attributes);
  if (droppedBlocks > 0) {
    notes.push(`опасные блоки удалены вместе с содержимым: ${droppedBlocks}`);
  }
  if (counters.blockedUrlCount > 0) {
    notes.push(`URL с запрещённой схемой: ${counters.blockedUrlCount} — атрибут удалён`);
  }
  if (removedTags.length > 0) {
    notes.push("теги вне whitelist развёрнуты: содержимое сохранено, оболочка удалена");
  }
  if (removedAttributes.length > 0) {
    notes.push("атрибуты вне whitelist удалены (включая обработчики on*)");
  }

  return {
    html,
    text: htmlToText(html),
    changed: html !== input,
    removedTags,
    removedAttributes,
    blockedUrls: counters.blockedUrls,
    notes,
  };
}

/** Плоский текст из уже очищенного HTML: для превью и подсчёта объёма. */
export function htmlToText(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]*>/g, " "))
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Текст → HTML для режима «вставили текст, а не разметку»: пустая строка —
 * новый абзац, одиночный перевод строки — `<br>`. Вход экранируется, поэтому
 * `<b>` в тексте остаётся текстом.
 */
export function textToHtml(text: string): string {
  const paragraphs = text
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0);
  return paragraphs
    .map((paragraph) => `<p>${paragraph.split("\n").map(escapeText).join("<br>")}</p>`)
    .join("");
}
