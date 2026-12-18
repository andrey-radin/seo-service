import { describe, expect, it } from "vitest";
import type { WebmasterLink } from "@seo/integrations";
import { buildBacklinkProfile, buildBacklinkProfileCsv, donorOf } from "./backlinks";

const NOW = new Date("2026-12-18T10:00:00Z");

function link(
  sourceUrl: string,
  targetUrl: string,
  discoveryDate = "",
  lastAccessDate: string | null = null,
): WebmasterLink {
  return { sourceUrl, targetUrl, discoveryDate, lastAccessDate };
}

const LINKS: WebmasterLink[] = [
  link("https://blog.donor-a.com/post", "https://site.test/a", "2026-12-01", "2026-12-10"),
  link("https://www.donor-a.com/x", "https://site.test/a", "2026-11-15"),
  link("https://donor-b.org/", "https://site.test/b", "2026-08-01", "2026-09-01"),
  link("not a url", "https://site.test/c", "2026-12-02"),
];

describe("donorOf", () => {
  it("сводит поддомены к регистрируемому домену и отбрасывает мусор", () => {
    expect(donorOf("https://blog.donor-a.com/post")).toBe("donor-a.com");
    expect(donorOf("https://www.donor-a.com/x")).toBe("donor-a.com");
    expect(donorOf("https://sub.donor-b.org/")).toBe("donor-b.org");
    expect(donorOf("not a url")).toBeNull();
  });
});

describe("buildBacklinkProfile", () => {
  it("агрегирует доноров, цели, месяцы и новые ссылки", () => {
    const report = buildBacklinkProfile("p1", LINKS, {
      hostId: "https:site.test:443",
      total: 10,
      maxLinks: 500,
      now: () => NOW,
    });
    expect(report.status).toBe("ok");
    expect(report.fetched).toBe(4);
    expect(report.total).toBe(10);
    expect(report.truncated).toBe(true);
    expect(report.uniqueDonors).toBe(2);
    expect(report.newLast30Days).toBe(1);
    expect(report.donors).toEqual([
      {
        domain: "donor-a.com",
        links: 2,
        targetUrls: ["https://site.test/a"],
        firstSeen: "2026-11-15",
        lastAccess: "2026-12-10",
      },
      {
        domain: "donor-b.org",
        links: 1,
        targetUrls: ["https://site.test/b"],
        firstSeen: "2026-08-01",
        lastAccess: "2026-09-01",
      },
    ]);
    // Ссылка без валидного донора не учитывается и в целях.
    expect(report.topTargets).toEqual([
      { url: "https://site.test/a", links: 2 },
      { url: "https://site.test/b", links: 1 },
    ]);
    expect(report.byMonth).toEqual([
      { month: "2026-08", links: 1 },
      { month: "2026-11", links: 1 },
      { month: "2026-12", links: 1 },
    ]);
    expect(report.notes.join(" ")).toContain("без анкоров и rel");
    expect(report.notes.join(" ")).toContain("профиль неполный");
  });

  it("недоступный источник и пустая выборка дают заметки, а не выдуманные данные", () => {
    const report = buildBacklinkProfile("p1", [], {
      hostId: "-",
      maxLinks: 100,
      status: "unavailable",
      now: () => NOW,
    });
    expect(report.status).toBe("unavailable");
    expect(report.fetched).toBe(0);
    expect(report.uniqueDonors).toBe(0);
    expect(report.truncated).toBe(false);
    expect(report.notes.join(" ")).toContain("источник недоступен");
    expect(report.notes.join(" ")).toContain("внешних ссылок не получено");
  });

  it("полная выборка не помечается как обрезанная", () => {
    const report = buildBacklinkProfile("p1", LINKS.slice(0, 3), {
      hostId: "host",
      total: 3,
      maxLinks: 500,
      now: () => NOW,
    });
    expect(report.truncated).toBe(false);
  });

  it("CSV: заголовок и строки доноров", () => {
    const report = buildBacklinkProfile("p1", LINKS, {
      hostId: "host",
      total: 4,
      maxLinks: 500,
      now: () => NOW,
    });
    const lines = buildBacklinkProfileCsv(report).trim().split("\n");
    expect(lines[0]).toBe("donor,links,targets,first_seen,last_access");
    expect(lines[1]).toBe("donor-a.com,2,1,2026-11-15,2026-12-10");
    expect(lines[2]).toBe("donor-b.org,1,1,2026-08-01,2026-09-01");
  });
});
