import { describe, expect, it } from "vitest";
import {
  isAllowedByRobots,
  parseRobots,
  robotsDecision,
  robotsPath,
  robotsUrlFor,
  selectGroup,
  selectGroupMatch,
} from "./robots";

const SAMPLE = `# комментарий
User-agent: *
Disallow: /admin
Allow: /admin/public
Disallow: /*.pdf$
Crawl-delay: 2

User-agent: SeoCenterBot
User-agent: OtherBot
Disallow: /

User-agent: *
Sitemap: https://site.test/sitemap.xml
`;

describe("parseRobots", () => {
  it("group-ит несколько User-agent строк в одну группу", () => {
    const file = parseRobots(SAMPLE);
    expect(file.groups).toHaveLength(3);
    expect(file.groups[0]?.agents).toEqual(["*"]);
    expect(file.groups[1]?.agents).toEqual(["seocenterbot", "otherbot"]);
    expect(file.groups[0]?.rules).toHaveLength(3);
    expect(file.groups[0]?.crawlDelayMs).toBe(2000);
  });

  it("собирает Sitemap независимо от группы", () => {
    expect(parseRobots(SAMPLE).sitemaps).toEqual(["https://site.test/sitemap.xml"]);
  });

  it("пустой Disallow не ограничивает", () => {
    const file = parseRobots("User-agent: *\nDisallow:\n");
    expect(file.groups[0]?.rules).toHaveLength(0);
    expect(isAllowedByRobots(file, "https://site.test/any", "bot")).toBe(true);
  });
});

describe("selectGroup", () => {
  it("берёт самое длинное совпадение UA, иначе *", () => {
    const file = parseRobots(SAMPLE);
    expect(selectGroup(file, "Mozilla/5.0 SeoCenterBot/1.0")?.agents).toEqual([
      "seocenterbot",
      "otherbot",
    ]);
    expect(selectGroup(file, "UnknownBot/1.0")?.agents).toEqual(["*"]);
  });

  it("без групп возвращает null", () => {
    expect(selectGroup(parseRobots(""), "bot")).toBeNull();
  });
});

describe("isAllowedByRobots", () => {
  const file = parseRobots(SAMPLE);

  it("длиннейшее правило побеждает (Allow /admin/public)", () => {
    expect(isAllowedByRobots(file, "https://site.test/admin", "bot")).toBe(false);
    expect(isAllowedByRobots(file, "https://site.test/admin/public/x", "bot")).toBe(true);
  });

  it("поддерживает wildcard и якорь $", () => {
    expect(isAllowedByRobots(file, "https://site.test/docs/file.pdf", "bot")).toBe(false);
    // $ якорит конец: .pdf в середине пути не блокируется
    expect(isAllowedByRobots(file, "https://site.test/docs/file.pdf?x=1", "bot")).toBe(true);
  });

  it("специфичная группа перекрывает *", () => {
    expect(isAllowedByRobots(file, "https://site.test/", "SeoCenterBot")).toBe(false);
    expect(isAllowedByRobots(file, "https://site.test/", "UnknownBot")).toBe(true);
  });

  it("null-файл разрешает всё", () => {
    expect(isAllowedByRobots(null, "https://site.test/", "bot")).toBe(true);
  });

  it("без подходящей группы разрешает всё", () => {
    const strict = parseRobots("User-agent: GoogleBot\nDisallow: /");
    expect(isAllowedByRobots(strict, "https://site.test/", "MyBot")).toBe(true);
  });
});

describe("selectGroupMatch / robotsDecision", () => {
  const file = parseRobots(SAMPLE);

  it("различает свою группу бота, `*` и отсутствие группы", () => {
    expect(selectGroupMatch(file, "SeoCenterBot/1.0").kind).toBe("specific");
    expect(selectGroupMatch(file, "UnknownBot/1.0").kind).toBe("wildcard");
    expect(selectGroupMatch(parseRobots(""), "bot").kind).toBe("none");
  });

  it("решение сопровождается правилом и группой", () => {
    expect(robotsDecision(file, "https://site.test/admin", "UnknownBot")).toMatchObject({
      allowed: false,
      group: "wildcard",
      rule: { allow: false, pattern: "/admin" },
    });
    expect(robotsDecision(file, "https://site.test/", "SeoCenterBot")).toMatchObject({
      allowed: false,
      group: "specific",
      rule: { allow: false, pattern: "/" },
    });
  });

  it("правило не совпало — разрешено с null-правилом", () => {
    expect(robotsDecision(file, "https://site.test/blog", "UnknownBot")).toMatchObject({
      allowed: true,
      group: "wildcard",
      rule: null,
    });
  });
});

describe("robotsPath / robotsUrlFor", () => {
  it("матчит path+query", () => {
    expect(robotsPath("https://site.test/a/b?c=1#x")).toBe("/a/b?c=1");
  });

  it("строит robots.txt по origin", () => {
    expect(robotsUrlFor("https://site.test/a/b?c=1")).toBe("https://site.test/robots.txt");
  });
});
