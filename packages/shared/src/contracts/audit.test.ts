import { describe, expect, it } from "vitest";
import { parseAuditReport } from "./audit";
import { writeJsonAtomic } from "../fs/atomic-json";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

describe("audit report contract", () => {
  const valid = {
    host: "example.com",
    site: "https://example.com/",
    generatedAt: "2026-11-12T10:30:00+03:00",
    summary: "Итог",
    points: [
      {
        point: "2.3",
        title: "Служебные теги",
        checkedPages: 40,
        summary: "вывод",
        positive: ["хорошо"],
        issues: [
          { title: "Пустые title", severity: "high", urls: ["https://example.com/page"], fix: "правка", count: 12 },
        ],
      },
    ],
  };

  it("парсит валидный отчёт", () => {
    const firstIssue = parseAuditReport(valid).points[0]!.issues[0]!;
    expect(firstIssue.severity).toBe("high");
  });

  it("отвергает недопустимый severity", () => {
    const issue = valid.points[0]!.issues[0]!;
    const bad = { ...valid, points: [{ ...valid.points[0], issues: [{ ...issue, severity: "urgent" }] }] };
    expect(() => parseAuditReport(bad)).toThrow();
  });

  it("отвергает >200 urls в issue", () => {
    const issue = valid.points[0]!.issues[0]!;
    const bad = {
      ...valid,
      points: [{ ...valid.points[0], issues: [{ ...issue, urls: Array(201).fill("https://a.io/x") }] }],
    };
    expect(() => parseAuditReport(bad)).toThrow();
  });
});

describe("writeJsonAtomic", () => {
  it("пишет JSON атомарно и читается обратно", () => {
    const path = join(tmpdir(), `atomic-test-${process.pid}-${Math.random()}.json`);
    writeJsonAtomic(path, { a: 1 }, 0o600);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ a: 1 });
  });
});
