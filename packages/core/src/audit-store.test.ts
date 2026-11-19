import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeJsonAtomic } from "@seo/shared";
import {
  normalizeAuditReport,
  normalizeSeverity,
  issueKey,
  scoreAudit,
  diffReports,
  setIssueStatus,
  applyReport,
  ISSUE_STATUS_TRANSITIONS,
  dueSchedules,
  formatRunMessage,
  readRuns,
  appendRun,
  lastRun,
  readIssues,
  writeIssues,
  saveSettings,
  readSettings,
  DEFAULT_SETTINGS,
  appendPositions,
  readPositions,
  positionsDelta,
  type AuditReport,
  type AuditIssue,
  type IssuesStore,
  type RunRecord,
} from "./audit-store";

function tmpRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "audit-store-"));
  return dir;
}

function drop(root: string): void {
  rmSync(root, { recursive: true, force: true });
}

const SAMPLE: AuditReport = {
  version: 1,
  host: "example.com",
  site: "https://example.com/",
  generatedAt: "2026-01-01T00:00:00Z",
  summary: "итог",
  points: [
    {
      point: "1.1",
      title: "Адреса страниц",
      checkedPages: 10,
      summary: "частично",
      positive: ["ЧПУ в основном ок"],
      issues: [
        {
          point: "1.1",
          title: "Дубли со слешем",
          severity: "high",
          urls: ["https://example.com/a", "https://example.com/a/"],
          fix: "301 редирект",
          count: 2,
        },
      ],
    },
  ],
};

describe("normalize / severity", () => {
  it("алиасы severity", () => {
    expect(normalizeSeverity("критично")).toBe("high");
    expect(normalizeSeverity("средняя")).toBe("medium");
    expect(normalizeSeverity("косметика")).toBe("low");
    expect(normalizeSeverity("unknown", "low")).toBe("low");
  });

  it("normalizeAuditReport принимает issues-строки и urls-строку", () => {
    const report = normalizeAuditReport({
      host: "example.com",
      url: "https://example.com/",
      generatedAt: "2026-02-01T00:00:00Z",
      points: [
        {
          id: "1.1",
          name: "Пункт",
          criticality: "критично",
          issues: [
            { title: "Пустой title", url: "https://example.com/x", fix: "заполнить", count: 3 },
            "Просто строка",
          ],
          checkedPages: 5,
          verdict: "вывод",
          positive: ["хорошо"],
        },
      ],
    } as unknown);
    expect(report).not.toBeNull();
    const r = report!;
    expect(r.host).toBe("example.com");
    expect(r.points[0]!.issues[0]!.severity).toBe("high");
    expect(r.points[0]!.issues[0]!.urls).toEqual(["https://example.com/x"]);
    expect(r.points[0]!.issues[0]!.count).toBe(3);
    expect(r.points[0]!.issues[1]!.title).toBe("Просто строка");
  });

  it("normalizeAuditReport пустой ввод → null", () => {
    expect(normalizeAuditReport(null)).toBeNull();
    expect(normalizeAuditReport({ points: [] })).toBeNull();
  });

  it("issueKey слагифицирует и усекает", () => {
    expect(issueKey("1.1", "Дубли со слешем")).toBe("1.1:дубли-со-слешем");
  });
});

describe("score + diff", () => {
  const report = (issues: AuditIssue[]): AuditReport => ({ ...SAMPLE, points: [{ ...SAMPLE.points[0]!, issues }] });

  it("score: high → fail, medium → warn, low → pass", () => {
    expect(scoreAudit(report([{ ...SAMPLE.points[0]!.issues[0]!, severity: "high" }])).gate).toBe("fail");
    expect(scoreAudit(report([{ ...SAMPLE.points[0]!.issues[0]!, severity: "medium" }])).gate).toBe("warn");
    expect(scoreAudit(report([{ ...SAMPLE.points[0]!.issues[0]!, severity: "low" }])).gate).toBe("pass");
  });

  it("penalty: 1 high = 12 → score 88", () => {
    const { score, counts, total } = scoreAudit(report([{ ...SAMPLE.points[0]!.issues[0]!, severity: "high" }]));
    expect(score).toBe(88);
    expect(counts.high).toBe(1);
    expect(total).toBe(1);
  });

  it("diffReports: added/fixed/persisting/score delta", () => {
    const a = report([{ ...SAMPLE.points[0]!.issues[0]!, title: "Проблема A", severity: "high" }]);
    const b = report([
      { ...SAMPLE.points[0]!.issues[0]!, title: "Проблема A", severity: "medium" },
      { ...SAMPLE.points[0]!.issues[0]!, title: "Проблема B", severity: "low" },
    ]);
    const delta = diffReports(a, b);
    expect(delta.added.map((d) => d.title)).toEqual(["Проблема B"]);
    expect(delta.fixed.map((d) => d.title)).toEqual([]);
    expect(delta.persisting).toBe(1);
    expect(delta.scoreFrom).toBe(88);
    expect(delta.scoreTo).toBe(95);
  });

  it("diffReports без prev: всё добавлено", () => {
    const delta = diffReports(null, SAMPLE);
    expect(delta.added).toHaveLength(1);
    expect(delta.fixed).toHaveLength(0);
    expect(delta.scoreFrom).toBeNull();
  });
});

describe("runs store", () => {
  it("append/last/read round-trip + лимит 1000", () => {
    const root = tmpRoot();
    try {
      const run: RunRecord = {
        id: "r1",
        host: "example.com",
        site: "https://example.com/",
        at: "2026-01-01T00:00:00Z",
        dir: "runs/1",
        points: ["1.1"],
        score: 88,
        gate: "fail",
        counts: { high: 1, medium: 0, low: 0 },
        jobId: "j1",
        scheduled: false,
      };
      appendRun(root, run);
      expect(readRuns(root).runs).toHaveLength(1);
      expect(lastRun(root, "example.com")).toEqual(run);
      expect(lastRun(root, "other.test")).toBeNull();
      expect(lastRun(root, "example.com", "r1")).toBeNull();
      // лимит: предзаполняем файл 1005 записями напрямую (1 атомарная запись),
      // appendRun должен обрезать до 1000.
      const many = tmpRoot();
      try {
        const big: RunRecord[] = [];
        for (let i = 0; i < 1005; i++) big.push({ ...run, id: `r${i}` });
        writeJsonAtomic(join(many, ".runs.json"), { version: 1, runs: big });
        appendRun(many, { ...run, id: "last" });
        expect(readRuns(many).runs).toHaveLength(1000);
      } finally {
        drop(many);
      }
    } finally {
      drop(root);
    }
  });

  it("readRuns на битом файле → пусто", () => {
    const root = tmpRoot();
    try {
      // не пишем .runs.json; только убеждаемся что пустой результат
      expect(readRuns(root).runs).toEqual([]);
    } finally {
      drop(root);
    }
  });
});

describe("issues store", () => {
  it("applyReport добавляет, возвращает добавившиеся/пропавшие", () => {
    const root = tmpRoot();
    try {
      const store: IssuesStore = { version: 1, hosts: {} };
      const one = applyReport(store, "example.com", SAMPLE, "run1", "2026-01-01T00:00:00Z");
      expect(one.added).toBe(1);
      expect(one.reopened).toBe(0);
      expect(one.vanished).toBe(0);
      const key = issueKey("1.1", "Дубли со слешем");
      expect(store.hosts["example.com"]!.issues[key]!.status).toBe("open");

      // второй прогон без проблемы → vanished
      const empty: AuditReport = { ...SAMPLE, points: [] };
      const two = applyReport(store, "example.com", empty, "run2", "2026-01-02T00:00:00Z");
      expect(two.vanished).toBe(1);
      expect(store.hosts["example.com"]!.issues[key]!.vanishedAt).toBe("2026-01-02T00:00:00Z");

      // вернулась → reopened если был fixed
      const st2: IssuesStore = { version: 1, hosts: {} };
      applyReport(st2, "example.com", SAMPLE, "r1", "2026-01-01T00:00:00Z");
      const rec = st2.hosts["example.com"]!.issues[key]!;
      expect(setIssueStatus(st2, "example.com", key, "fixed")).toBe(true);
      expect(rec.status).toBe("fixed");
      // вернулась
      applyReport(st2, "example.com", SAMPLE, "r2", "2026-01-02T00:00:00Z");
      expect(rec.status).toBe("open");
    } finally {
      drop(root);
    }
  });

  it("setIssueStatus соблюдает переходы", () => {
    const store: IssuesStore = { version: 1, hosts: {} };
    const key = issueKey("1.1", "Дубли со слешем");
    applyReport(store, "example.com", SAMPLE, "r1", "2026-01-01T00:00:00Z");
    expect(setIssueStatus(store, "example.com", key, "fixed")).toBe(true);
    // fixed → in_progress запрещено
    expect(setIssueStatus(store, "example.com", key, "in_progress")).toBe(false);
    // fixed → open можно
    expect(setIssueStatus(store, "example.com", key, "open")).toBe(true);
    // x -> x обновляет note и возвращает true
    expect(setIssueStatus(store, "example.com", key, "open", "нужный", "2026-01-03T00:00:00Z")).toBe(true);
    expect(store.hosts["example.com"]!.issues[key]!.note).toBe("нужный");
    // нет такой проблемы
    expect(setIssueStatus(store, "example.com", "zz", "open")).toBe(false);
    // transitions константа
    expect(ISSUE_STATUS_TRANSITIONS.open).toEqual(["in_progress", "fixed", "ignored"]);
  });

  it("writeIssues/readIssues persistent", () => {
    const root = tmpRoot();
    try {
      const store: IssuesStore = { version: 1, hosts: {} };
      applyReport(store, "example.com", SAMPLE, "r1", "2026-01-01T00:00:00Z");
      writeIssues(root, store);
      const loaded = readIssues(root);
      expect(loaded.hosts["example.com"]!.issues).toBeDefined();
    } finally {
      drop(root);
    }
  });
});

describe("settings / schedules", () => {
  const settings = () => ({
    ...structuredClone(DEFAULT_SETTINGS),
    schedules: [
      {
        host: "example.com",
        site: "https://example.com/",
        points: [{ point: "1.1", skill: "adresa-stranits" }],
        everyDays: 7,
        hour: 9,
        enabled: true,
        lastRunAt: "2026-01-01T00:00:00Z",
      },
    ],
  });

  it("dueSchedules: срок наступил → в списке, не наступил → нет", () => {
    // Заметка: getHours() работает в локальном поясе, поэтому timestamps строим локально.
    const cfg = () => settings() as never;
    const onTime = new Date(2026, 0, 9, 10, 0, 0); // локально 10:00, > 7 дней после lastRunAt
    const notDue = new Date(2026, 0, 5, 10, 0, 0); // ~2 дня, ещё не срок
    const beforeHour = new Date(2026, 0, 9, 8, 0, 0); // срок наступил, но час ещё не прошёл
    expect(dueSchedules(cfg(), onTime.getTime())).toHaveLength(1);
    expect(dueSchedules(cfg(), notDue.getTime())).toHaveLength(0);
    expect(dueSchedules(cfg(), beforeHour.getTime())).toHaveLength(0);
  });

  it("saveSettings нормализует расписание", () => {
    const root = tmpRoot();
    try {
      saveSettings(root, {
        schedules: [
          {
            host: "h",
            site: "s",
            points: [{ point: "1.1", skill: "sk" }],
            everyDays: 999,
            hour: 99,
            enabled: true,
          },
        ],
      });
      const saved = readSettings(root);
      expect(saved.schedules[0]!.everyDays).toBe(90);
      expect(saved.schedules[0]!.hour).toBe(23);
    } finally {
      drop(root);
    }
  });
});

describe("telegram message", () => {
  it("formatRunMessage агрегирует", () => {
    const msg = formatRunMessage("example.com", {
      id: "r1",
      host: "example.com",
      site: "https://example.com/",
      at: "2026-01-01T00:00:00Z",
      dir: "d",
      points: ["1.1"],
      score: 88,
      gate: "fail",
      counts: { high: 1, medium: 0, low: 0 },
    }, {
      scoreFrom: 92,
      scoreTo: 88,
      added: [{ key: "a", point: "1.1", title: "A", severity: "high" }],
      fixed: [],
      persisting: 3,
    });
    expect(msg).toContain("Гейт: ⛔ не пройден");
    expect(msg).toContain("Скор: 92 → 88");
    expect(msg).toContain("Новых: 1, закрыто: 0, осталось: 3");
  });
});

describe("positions", () => {
  it("append/read/delta", () => {
    const root = tmpRoot();
    try {
      const pos = (date: string, query: string, page: string, position: number) => ({
        id: `${date}-${query}`,
        host: "example.com",
        site: "https://example.com/",
        date,
        query,
        page,
        position,
        clicks: 10,
        impressions: 100,
        ctr: 0.1,
        source: "gsc" as const,
      });
      appendPositions(root, [pos("2026-01-01", "seo", "/a", 3), pos("2026-01-01", "audit", "/b", 5)]);
      appendPositions(root, [pos("2026-01-08", "seo", "/a", 1)]);
      expect(readPositions(root).positions).toHaveLength(3);
      const delta = positionsDelta(root, "example.com", "2026-01-01", "2026-01-08");
      const row = delta.find((d) => d.query === "seo")!;
      expect(row.positionFrom).toBe(3);
      expect(row.positionTo).toBe(1);
      expect(row.change).toBe(-2);
      const missing = delta.find((d) => d.query === "audit")!;
      expect(missing.positionTo).toBeNull();
    } finally {
      drop(root);
    }
  });
});
