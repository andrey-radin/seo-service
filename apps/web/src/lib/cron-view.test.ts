import { describe, expect, it } from "vitest";
import { describeCron } from "./cron-view";

describe("describeCron", () => {
  it("распознаёт ежедневное расписание", () => {
    expect(describeCron("0 9 * * *")).toBe("каждый день в 09:00");
    expect(describeCron("30 18 * * *")).toBe("каждый день в 18:30");
  });

  it("распознаёт еженедельное по дням", () => {
    expect(describeCron("0 9 * * 1")).toBe("пн в 09:00");
    expect(describeCron("0 9 * * 3,5")).toBe("ср, пт в 09:00");
    expect(describeCron("15 10 * * 0,6")).toBe("вс, сб в 10:15");
    expect(describeCron("0 8 * * 0,1,2,3,4,5,6")).toBe("ежедневно в 08:00");
    expect(describeCron("0 8 * * 7")).toBe("вс в 08:00");
  });

  it("распознаёт ежемесячное", () => {
    expect(describeCron("0 9 1 * *")).toBe("1-го числа каждого месяца в 09:00");
    expect(describeCron("30 7 15 * *")).toBe("15-го числа каждого месяца в 07:30");
  });

  it("распознаёт интервальные", () => {
    expect(describeCron("0 */6 * * *")).toBe("каждые 6 ч в 00 мин");
    expect(describeCron("*/15 * * * *")).toBe("каждые 15 мин");
  });

  it("возвращает исходную строку для сложных выражений", () => {
    expect(describeCron("0 9 1 * 1")).toBe("0 9 1 * 1");
    expect(describeCron("0 9 * 6 *")).toBe("0 9 * 6 *");
    expect(describeCron("bad cron")).toBe("bad cron");
    expect(describeCron("0 9 * * 1-5")).toBe("0 9 * * 1-5");
  });
});
