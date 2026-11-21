/**
 * 2.5 «Исходящие ссылки»: чистые функции разбора внешних ссылок.
 *
 * Всё считается по уже извлечённым `PageFacts.links` — сеть не нужна, поэтому
 * функция пригодна и для правил, и для агрегата по прогону.
 *
 * Что здесь сознательно НЕ делается:
 *  - «свои ресурсы компании» не угадываются: поддомен проекта — не всегда свой
 *    ресурс, а чужой поддомен — не всегда чужой. Решение принимает человек по
 *    списку доменов проекта, а мы только показываем факты;
 *  - счётчики/аналитика исключаются из проверок: их ссылки не являются
 *    контентом страницы, и предлагать их закрывать бессмысленно
 *    (`ОБЯЗАТЕЛЬНЫЕ ПРАВКИ` из SKILL.md 2.5).
 */

export interface LinkLike {
  href: string;
  rel: string | null;
  text: string;
}

export interface ExternalLink {
  /** Абсолютный URL; относительные и `mailto:` сюда не попадают. */
  href: string;
  /** Хост без `www.`, в нижнем регистре. */
  host: string;
  /** Исходный `rel` как в HTML (`null` — атрибута нет). */
  rel: string | null;
  /** Есть ли `nofollow`/`sponsored`/`ugc` — любое из них закрывает ссылку. */
  closed: boolean;
  /** Видимый текст анкора. */
  text: string;
}

/**
 * Домены счётчиков и аналитики: их ссылки — не контент страницы.
 * Список короткий и явный; всё незнакомое считается обычной внешней ссылкой.
 */
const COUNTER_HOSTS = [
  "yandex.ru",
  "mc.yandex.ru",
  "metrika.yandex.ru",
  "google-analytics.com",
  "googletagmanager.com",
  "doubleclick.net",
  "top-fwz1.mail.ru",
  "top.mail.ru",
  "vk.com",
  "counter.rambler.ru",
  "liveinternet.ru",
  "hotjar.com",
  "clarity.ms",
] as const;

function normalizeHost(host: string): string {
  return host.toLowerCase().replace(/^www\./, "");
}

/** Хост является счётчиком/аналитикой (включая поддомены). */
export function isCounterHost(host: string): boolean {
  const normalized = normalizeHost(host);
  return COUNTER_HOSTS.some(
    (counter) => normalized === counter || normalized.endsWith(`.${counter}`),
  );
}

function hostOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return normalizeHost(parsed.hostname);
  } catch {
    return null;
  }
}

const CLOSING_REL = /(?:^|\s)(?:nofollow|sponsored|ugc)(?:\s|$)/i;

/**
 * Внешние ссылки страницы: всё, что ведёт на другой хост, кроме счётчиков.
 * Относительные ссылки, `mailto:`, `tel:`, `javascript:` и якоря отбрасываются.
 */
export function externalLinks(pageUrl: string, links: readonly LinkLike[]): ExternalLink[] {
  const ownHost = hostOf(pageUrl);
  const result: ExternalLink[] = [];
  for (const link of links) {
    let absolute: URL;
    try {
      absolute = new URL(link.href, pageUrl);
    } catch {
      continue;
    }
    const host = hostOf(absolute.toString());
    if (host === null) continue;
    if (ownHost !== null && host === ownHost) continue;
    if (isCounterHost(host)) continue;
    result.push({
      href: absolute.toString(),
      host,
      rel: link.rel,
      closed: link.rel !== null && CLOSING_REL.test(link.rel),
      text: link.text,
    });
  }
  return result;
}

export interface ExternalHostSummary {
  host: string;
  links: number;
  /** Ссылок без закрывающего `rel` (`nofollow`/`sponsored`/`ugc`). */
  open: number;
  sampleAnchors: string[];
}

/** Сводка по доменам: сколько ссылок и сколько из них открыто для индексации. */
export function summarizeByHost(links: readonly ExternalLink[]): ExternalHostSummary[] {
  const byHost = new Map<string, ExternalLink[]>();
  for (const link of links) {
    const list = byHost.get(link.host) ?? [];
    list.push(link);
    byHost.set(link.host, list);
  }

  return [...byHost.entries()]
    .map(([host, items]) => ({
      host,
      links: items.length,
      open: items.filter((item) => !item.closed).length,
      sampleAnchors: [
        ...new Set(items.map((item) => item.text.trim()).filter((text) => text.length > 0)),
      ].slice(0, 3),
    }))
    .sort((left, right) => right.links - left.links || left.host.localeCompare(right.host));
}
