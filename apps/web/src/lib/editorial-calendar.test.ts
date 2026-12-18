import { describe, expect, it } from "vitest";
import { buildEditorialCalendar, type EditorialItem, type EditorialSchedule } from "./editorial-calendar";

const items: EditorialItem[] = [
  { id: "1", slug: "new", primaryUrl: null, status: "review", ownerId: "u1", updatedAt: new Date("2026-11-29T10:00:00Z") },
  { id: "2", slug: "old", primaryUrl: "https://example.test/old", status: "published", ownerId: "u2", updatedAt: new Date("2026-11-20T10:00:00Z") },
];
const schedules: EditorialSchedule[] = [
  { id: "s1", itemId: "2", kind: "content_produce", status: "active", nextRunAt: new Date("2026-12-05T09:00:00Z") },
  { id: "s2", itemId: null, kind: "content_release", status: "paused", nextRunAt: new Date("2026-12-01T09:00:00Z") },
];

describe("buildEditorialCalendar", () => {
  it("combines production items and scheduled releases without inventing dates", () => {
    const rows = buildEditorialCalendar({ items, schedules, assignees: [{ id: "u1", name: "Анна" }, { id: "u2", name: "Иван" }] });
    expect(rows[0]).toMatchObject({ itemId: "2", title: "old", owner: "Иван", date: "2026-12-05", state: "Запланировано" });
    expect(rows.find((row) => row.itemId === "1")).toMatchObject({ owner: "Анна", date: null, state: "Без срока" });
    expect(rows.some((row) => row.scheduleId === "s2" && row.itemId === null)).toBe(true);
  });
});
