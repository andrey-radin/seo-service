import { describe, expect, it } from "vitest";
import { extractExtraFacts } from "../helpers/extra-audit";
import { extractPageFacts, type PageFacts } from "../helpers/page";
import { RULES } from "../rules/index";
import {
  EXTRA_CATEGORIES,
  EXTRA_CATEGORY_LIMITS,
  EXTRA_RULES,
  categoryRuleIds,
  extraRulesFor,
} from "./index";

function factsOf(html: string, url = "https://site.test/page"): PageFacts {
  const facts = extractPageFacts(html, url);
  facts.extra = extractExtraFacts(html);
  return facts;
}

const CTX = {
  crawlablePages: 1,
  thresholds: { ttfbWarnMs: 1_000, htmlMaxBytes: 1_000, maxRenderBlocking: 1 },
};

const rule = (id: string) => EXTRA_RULES.find((entry) => entry.rule.id === id)!.rule;

describe("extra audit registry (F-T2-16)", () => {
  it("содержит 35 правил и не пересекается с SEO-реестром", () => {
    expect(EXTRA_RULES).toHaveLength(35);
    const ids = EXTRA_RULES.map((entry) => entry.rule.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids]).toEqual([...ids].sort());
    const seoIds = new Set(RULES.map((entry) => entry.id));
    expect(ids.filter((id) => seoIds.has(id))).toEqual([]);
  });

  it("каждая запись имеет допустимую категорию и метаданные", () => {
    for (const entry of EXTRA_RULES) {
      expect(EXTRA_CATEGORIES).toContain(entry.category);
      expect(entry.rule.implVersion).toMatch(/^\d+\.\d+\.\d+$/);
      expect(entry.rule.deps.every((dep) => dep.startsWith("helpers/"))).toBe(true);
    }
  });

  it("фильтрует правила по категориям", () => {
    expect(extraRulesFor(["perf"]).every((entry) => entry.category === "perf")).toBe(true);
    expect(categoryRuleIds(["hreflang"])).toHaveLength(4);
    expect(categoryRuleIds(["a11y", "perf"])).toHaveLength(22);
    expect(categoryRuleIds(["images"])).toHaveLength(3);
    expect(categoryRuleIds(["outlinks"])).toHaveLength(2);
    expect(categoryRuleIds(["social"])).toHaveLength(3);
    expect(categoryRuleIds(["semantic"])).toHaveLength(1);
  });

  it("оценивает каждое правило без исключений", () => {
    const page = factsOf("<html lang=\"ru\"><body><p>текст</p></body></html>");
    for (const entry of EXTRA_RULES) {
      expect(() => entry.rule.evaluate(page, CTX)).not.toThrow();
    }
  });
});

describe("a11y rules", () => {
  it("alt: пустой alt — не находка, отсутствие атрибута — находка", () => {
    expect(rule("a11y_img_alt_missing").evaluate(factsOf("<img src=\"/a.png\">"), CTX)).toHaveLength(1);
    expect(rule("a11y_img_alt_missing").evaluate(factsOf("<img src=\"/a.png\" alt=\"\">"), CTX)).toHaveLength(0);
  });

  it("находит неразмеченные поля, кнопки, ссылки и iframe", () => {
    const html = `<html lang="ru"><body>
      <a href="/x"></a>
      <button></button>
      <input name="q">
      <iframe src="/x"></iframe>
    </body></html>`;
    const page = factsOf(html);
    expect(rule("a11y_link_name_missing").evaluate(page, CTX)).toHaveLength(1);
    expect(rule("a11y_button_name_missing").evaluate(page, CTX)).toHaveLength(1);
    expect(rule("a11y_form_label_missing").evaluate(page, CTX)).toHaveLength(1);
    expect(rule("a11y_iframe_title_missing").evaluate(page, CTX)).toHaveLength(1);
  });

  it("не ругается на страницу с корректной разметкой", () => {
    const html = `<html lang="ru"><body>
      <a href="#main">К содержимому</a>
      <main>
        <h1>Заголовок</h1>
        <h2>Подзаголовок</h2>
        <img src="/a.png" alt="котёл" width="10" height="10">
        <a href="/x">Ссылка</a>
        <button>Отправить</button>
        <label for="q">Поиск</label><input id="q" name="q">
        <iframe src="/map" title="Карта"></iframe>
      </main>
    </body></html>`;
    const page = factsOf(html);
    for (const id of [
      "a11y_img_alt_missing",
      "a11y_link_name_missing",
      "a11y_button_name_missing",
      "a11y_form_label_missing",
      "a11y_iframe_title_missing",
      "a11y_heading_order_skip",
      "a11y_landmark_missing",
      "a11y_skip_link_missing",
      "a11y_viewport_zoom_disabled",
    ]) {
      expect(rule(id).evaluate(page, CTX)).toHaveLength(0);
    }
  });

  it("находит пропуск уровня заголовков, дубли id и положительный tabindex", () => {
    const page = factsOf(`<html lang="ru"><body>
      <h1>Один</h1><h4>Четыре</h4>
      <div id="x"></div><div id="x"></div>
      <span tabindex="3">Три</span>
    </body></html>`);
    expect(rule("a11y_heading_order_skip").evaluate(page, CTX)).toHaveLength(1);
    expect(rule("a11y_duplicate_id").evaluate(page, CTX)).toHaveLength(1);
    expect(rule("a11y_positive_tabindex").evaluate(page, CTX)).toHaveLength(1);
  });

  it("контраст честно не проверяется и это записано в лимитах", () => {
    expect(EXTRA_RULES.some((entry) => entry.rule.id.includes("contrast"))).toBe(false);
    expect(EXTRA_CATEGORY_LIMITS.a11y.join(" ")).toMatch(/контраст/i);
  });
});

describe("perf rules", () => {
  it("TTFB берётся из фактов и порога конфига", () => {
    const page = factsOf("<html lang=\"ru\"><body><p>текст</p></body></html>");
    page.ttfbMs = 1_200;
    expect(rule("perf_ttfb_slow").evaluate(page, CTX)).toHaveLength(1);
    page.ttfbMs = 900;
    expect(rule("perf_ttfb_slow").evaluate(page, CTX)).toHaveLength(0);
    page.ttfbMs = null;
    expect(rule("perf_ttfb_slow").evaluate(page, CTX)).toHaveLength(0);
  });

  it("размер HTML сравнивается с порогом", () => {
    const page = factsOf("<html lang=\"ru\"><body><p>текст</p></body></html>");
    page.htmlBytes = 2_000;
    expect(rule("perf_html_too_large").evaluate(page, CTX)).toHaveLength(1);
    page.htmlBytes = 500;
    expect(rule("perf_html_too_large").evaluate(page, CTX)).toHaveLength(0);
  });

  it("блокирующие ресурсы считаются вместе со стилями", () => {
    const page = factsOf(
      `<html lang="ru"><head>
        <link rel="stylesheet" href="/a.css">
        <script src="/a.js"></script>
      </head><body></body></html>`,
    );
    expect(rule("perf_render_blocking").evaluate(page, CTX)).toHaveLength(1);
    expect(rule("perf_render_blocking").evaluate(page, { ...CTX, thresholds: { maxRenderBlocking: 10 } })).toHaveLength(0);
  });

  it("изображения без размеров — отдельная находка", () => {
    const page = factsOf("<html lang=\"ru\"><body><img src=\"/a.png\" alt=\"a\"></body></html>");
    expect(rule("perf_img_dimensions_missing").evaluate(page, CTX)).toHaveLength(1);
  });

  it("полевые метрики честно не проверяются", () => {
    expect(EXTRA_RULES.some((entry) => /lcp|cls|inp|crux/i.test(entry.rule.id))).toBe(false);
    expect(EXTRA_CATEGORY_LIMITS.perf.join(" ")).toMatch(/LCP/);
  });
});

describe("hreflang rules", () => {
  it("требует self-referencing запись", () => {
    const withSelf = factsOf(
      `<html lang="ru"><head>
        <link rel="alternate" hreflang="ru" href="https://site.test/page">
        <link rel="alternate" hreflang="en" href="https://site.test/en/page">
      </head><body></body></html>`,
    );
    expect(rule("hreflang_self_missing").evaluate(withSelf, CTX)).toHaveLength(0);

    const withoutSelf = factsOf(
      `<html lang="ru"><head>
        <link rel="alternate" hreflang="en" href="https://site.test/en/page">
      </head><body></body></html>`,
    );
    expect(rule("hreflang_self_missing").evaluate(withoutSelf, CTX)).toHaveLength(1);
  });

  it("без hreflang разметки правил не срабатывает", () => {
    const page = factsOf("<html lang=\"ru\"><body></body></html>");
    expect(rule("hreflang_self_missing").evaluate(page, CTX)).toHaveLength(0);
    expect(rule("hreflang_lang_invalid").evaluate(page, CTX)).toHaveLength(0);
    expect(rule("hreflang_href_relative").evaluate(page, CTX)).toHaveLength(0);
  });

  it("ловит некорректный код языка и относительный href", () => {
    const page = factsOf(
      `<html lang="ru"><head>
        <link rel="alternate" hreflang="russian language" href="/ru">
      </head><body></body></html>`,
    );
    expect(rule("hreflang_lang_invalid").evaluate(page, CTX)).toHaveLength(1);
    expect(rule("hreflang_href_relative").evaluate(page, CTX)).toHaveLength(1);
  });

  it("x-default не считается self-referencing", () => {
    const page = factsOf(
      `<html lang="ru"><head>
        <link rel="alternate" hreflang="x-default" href="https://site.test/page">
      </head><body></body></html>`,
    );
    expect(rule("hreflang_self_missing").evaluate(page, CTX)).toHaveLength(1);
  });
});

describe("images rules (2.4)", () => {
  it("title: отсутствие у изображения — находка, наличие — нет", () => {
    expect(rule("img_title_missing").evaluate(factsOf("<img src=\"/a.png\" alt=\"a\">"), CTX)).toHaveLength(1);
    expect(rule("img_title_missing").evaluate(factsOf("<img src=\"/a.png\" alt=\"a\" title=\"Фото котла\">"), CTX)).toHaveLength(0);
    expect(rule("img_title_missing").evaluate(factsOf("<html lang=\"ru\"><body></body></html>"), CTX)).toHaveLength(0);
  });

  it("legacy: GIF/BMP/JPG/PNG отмечаются без скачивания файла", () => {
    const page = factsOf(`<html lang="ru"><body>
      <img src="/a.gif" alt="a">
      <img src="/b.bmp" alt="b">
      <img src="/c.webp" alt="c">
      <img src="/d.avif" alt="d">
    </body></html>`);
    const findings = rule("img_legacy_format").evaluate(page, CTX);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.data).toMatchObject({ legacy: 2, total: 4 });
  });

  it("lazy: отсутствует у не-LCP изображений, но не у единственного", () => {
    const page = factsOf(`<html lang="ru"><body>
      <img src="/first.png" alt="first" width="10" height="10">
      <img src="/second.png" alt="second" width="10" height="10">
      <img src="/third.png" alt="third" width="10" height="10" loading="lazy">
    </body></html>`);
    const findings = rule("img_lazy_missing").evaluate(page, CTX);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.data).toMatchObject({ missing: 1, checked: 2 });

    const single = factsOf(`<html lang="ru"><body><img src="/a.png" alt="a"></body></html>`);
    expect(rule("img_lazy_missing").evaluate(single, CTX)).toHaveLength(0);
  });
});

describe("outlinks rules (2.5)", () => {
  it("nofollow: открытые внешние ссылки показываются с доменами", () => {
    const page = factsOf(`<html lang="ru"><body>
      <a href="https://partner.test/item" rel="noopener">Партнёр</a>
      <a href="https://blog.test/article">Статья</a>
      <a href="https://metrika.yandex.ru/watch">Счётчик</a>
      <a href="/internal">Внутренняя</a>
    </body></html>`, "https://site.test/page");
    const findings = rule("outlink_nofollow_missing").evaluate(page, CTX);
    expect(findings).toHaveLength(1);
    const data = findings[0]!.data as { open: number; external: number };
    expect(data.open).toBe(2);
    // метрика-счётчик и своя страница не считаются внешними (external = partner + blog)
    expect(data.external).toBe(2);
    const hosts = (findings[0]!.data as { hosts: Array<{ host: string }> }).hosts;
    expect(hosts.map((entry) => entry.host)).toEqual(expect.arrayContaining(["partner.test", "blog.test"]));
  });

  it("nofollow: закрытые ссылки и пустая страница — не находка", () => {
    const closed = factsOf(`<html lang="ru"><body>
      <a href="https://blog.test/a" rel="nofollow noopener">A</a>
      <a href="https://blog.test/b" rel="sponsored">B</a>
      <a href="https://blog.test/c" rel="ugc">C</a>
    </body></html>`, "https://site.test/page");
    expect(rule("outlink_nofollow_missing").evaluate(closed, CTX)).toHaveLength(0);
    expect(rule("outlink_nofollow_missing").evaluate(factsOf("<html lang=\"ru\"><body></body></html>"), CTX)).toHaveLength(0);
  });

  it("external-many: порог берётся из конфига, по умолчанию 20", () => {
    const anchors = Array.from({ length: 25 }, (_, i) =>
      `<a href="https://partner.test/${i}">Ссылка ${i}</a>`,
    ).join("\n");
    const page = factsOf(`<html lang="ru"><body>${anchors}</body></html>`, "https://site.test/page");
    const defaultOut = rule("outlink_external_many").evaluate(page, CTX);
    expect(defaultOut).toHaveLength(1);
    expect(defaultOut[0]!.data).toMatchObject({ external: 25, threshold: 20 });

    const lenient = rule("outlink_external_many").evaluate(page, { ...CTX, thresholds: { outlinkMaxExternal: 30 } });
    expect(lenient).toHaveLength(0);
  });
});

describe("a11y additions (social-gap round)", () => {
  it("meta refresh: http-equiv=refresh � head � �������, � body � ���", () => {
    const page = factsOf(`<html lang="ru"><head><meta http-equiv="refresh" content="5;url=/next"></head><body><p>x</p></body></html>`);
    expect(rule("a11y_meta_refresh").evaluate(page, CTX)).toHaveLength(1);
    const clean = factsOf(`<html lang="ru"><head><meta charset="utf-8"></head><body><p>x</p></body></html>`);
    expect(rule("a11y_meta_refresh").evaluate(clean, CTX)).toHaveLength(0);
  });

  it("empty link: href=#, ������ � javascript: ���������, ���������� � ���", () => {
    const page = factsOf(`<html lang="ru"><body>
      <a href="#">�����</a>
      <a href="javascript:void(0)">js</a>
      <a>��� href</a>
      <a href="/real">ok</a>
    </body></html>`);
    const findings = rule("a11y_empty_link").evaluate(page, CTX);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.data).toMatchObject({ count: 3 });
  });

  it("iframe aria-hidden: ������� iframe � �������, ������� ��� title ������� ������ ��������", () => {
    const page = factsOf(`<html lang="ru"><body>
      <iframe src="https://widget.test" aria-hidden="true"></iframe>
      <iframe src="https://map.test" title="�����"></iframe>
    </body></html>`);
    expect(rule("a11y_iframe_aria_hidden").evaluate(page, CTX)).toHaveLength(1);
    expect(rule("a11y_iframe_title_missing").evaluate(page, CTX)).toHaveLength(0);
  });
});

describe("social rules (2.6)", () => {
  it("og-missing: ��� og:title/description/image � ������� �� ������� missing", () => {
    const page = factsOf(`<html lang="ru"><head>
      <meta property="og:title" content="T">
    </head><body><p>x</p></body></html>`);
    const findings = rule("social_og_missing").evaluate(page, CTX);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.data).toMatchObject({ missing: ["ogDescription", "ogImage"] });
  });

  it("og-missing: ������ ����� og � �� �������", () => {
    const page = factsOf(`<html lang="ru"><head>
      <meta property="og:title" content="T"><meta property="og:description" content="D">
      <meta property="og:image" content="https://site.test/i.png">
    </head><body><p>x</p></body></html>`);
    expect(rule("social_og_missing").evaluate(page, CTX)).toHaveLength(0);
  });

  it("og-url-mismatch: og:url �� ������ ����� � �������, ����������� � ���", () => {
    const mismatch = factsOf(`<html lang="ru"><head><meta property="og:url" content="https://site.test/other"></head><body><p>x</p></body></html>`, "https://site.test/page");
    expect(rule("social_og_url_mismatch").evaluate(mismatch, CTX)).toHaveLength(1);
    const match = factsOf(`<html lang="ru"><head><meta property="og:url" content="https://site.test/page"></head><body><p>x</p></body></html>`, "https://site.test/page");
    expect(rule("social_og_url_mismatch").evaluate(match, CTX)).toHaveLength(0);
    const absent = factsOf(`<html lang="ru"><body><p>x</p></body></html>`);
    expect(rule("social_og_url_mismatch").evaluate(absent, CTX)).toHaveLength(0);
  });

  it("twitter-card: og ����, twitter:card ��� � info-�������; card ���� � �����", () => {
    const page = factsOf(`<html lang="ru"><head>
      <meta property="og:title" content="T"><meta property="og:description" content="D">
      <meta property="og:image" content="https://site.test/i.png">
    </head><body><p>x</p></body></html>`);
    expect(rule("social_twitter_card_missing").evaluate(page, CTX)).toHaveLength(1);
    const withCard = factsOf(`<html lang="ru"><head>
      <meta property="og:title" content="T"><meta name="twitter:card" content="summary_large_image">
    </head><body><p>x</p></body></html>`);
    expect(rule("social_twitter_card_missing").evaluate(withCard, CTX)).toHaveLength(0);
  });
});

describe("a11y aria-hidden-focus", () => {
  it("aria-hidden на ссылке и на контейнере с кнопкой — находки, на чистом div — нет", () => {
    const page = factsOf(`<html lang="ru"><body>
      <a href="/x" aria-hidden="true">скрытая ссылка</a>
      <div aria-hidden="true"><button>скрытая кнопка</button></div>
      <div aria-hidden="true"><p>просто текст</p></div>
    </body></html>`);
    const findings = rule("a11y_aria_hidden_focus").evaluate(page, CTX);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.data).toMatchObject({ count: 2 });
    const clean = factsOf(`<html lang="ru"><body><div aria-hidden="true">text</div></body></html>`);
    expect(rule("a11y_aria_hidden_focus").evaluate(clean, CTX)).toHaveLength(0);
  });
});
