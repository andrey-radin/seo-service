import { expect, it } from "vitest";
import { scheduleHistoryView } from "./schedule-history";

const entry = {
  id: "o", scheduleId: "s", scheduledAt: new Date("2027-01-03T21:00:00Z"), runId: "r", status: "done",
  reportId: "file", path: "package.json", format: "docx", error: null, errorClass: null,
  from: "2026-12-28", to: "2027-01-04",
};

it("показывает причину нехватки кредитов до создания запуска", async () => {
  const history = await scheduleHistoryView([{ ...entry, status: "failed", runId: null,
    error: "Недостаточно кредитов: требуется 100, доступно 2" }]);
  expect(history.s?.[0]?.error).toContain("Недостаточно кредитов");
});

it("показывает период и доступный файл только для завершённой проверки, не передаёт путь и технические ошибки", async () => {
  const history = await scheduleHistoryView([
    { ...entry, id: "failed", status: "failed", errorClass: "timeout", error: "internal message" },
    { ...entry, id: "missing", path: "nonexistent-weekly-report.docx" },
    { ...entry, id: "waiting", status: "running", reportId: null },
    entry,
  ]);
  expect(history.s).toMatchObject([
    { report: null, error: "Превышено время ожидания" }, { report: null }, { report: null },
    { report: { id: "file", format: "DOCX" }, period: "28.12.2026 – 04.01.2027" },
  ]);
  expect(JSON.stringify(history)).not.toMatch(/internal message|package.json|nonexistent/);
});
