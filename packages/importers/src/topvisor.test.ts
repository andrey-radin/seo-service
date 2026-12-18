import { describe, expect, it } from "vitest";
import { parseTopvisorCsv } from "./topvisor";

describe("parseTopvisorCsv", () => {
  it("парсит реальный формат TopVizor: колонки дат + позиции", () => {
    const csv = [
      'Запросы,"Имя группы",2026-11-01,2026-10-01,2025-12-01',
      'wolf,"Бренд (главная)",4,16,2',
      '"wolf rus","Бренд (главная)",1,1,1',
    ].join("\n");

    const rows = parseTopvisorCsv(csv);
    expect(rows).toHaveLength(6);
    expect(rows[0]).toMatchObject({ phrase: "wolf", group: "Бренд (главная)", date: "2026-11-01", organicPosition: 4, status: "found" });
    expect(rows[1]).toMatchObject({ phrase: "wolf", group: "Бренд (главная)", date: "2026-10-01", organicPosition: 16, status: "found" });
    expect(rows[3]).toMatchObject({ phrase: "wolf rus", date: "2026-11-01", organicPosition: 1, status: "found" });
    expect(rows[5]).toMatchObject({ phrase: "wolf rus", date: "2025-12-01", organicPosition: 1, status: "found" });
  });

  it("не падает на пустые значения и находит колонки по синонимам", () => {
    const csv = "phrase,position,date,region,engine\r\nkeyword,,2026-11-01,ru,yandex";
    const rows = parseTopvisorCsv(csv);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ phrase: "keyword", date: "2026-11-01", organicPosition: null, status: "unavailable" });
  });
});
