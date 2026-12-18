/**
 * Отображение дат в интерфейсе: фиксированный МСК (Europe/Moscow).
 *
 * В БД и в окнах запросов время остаётся UTC — меняется только вывод, чтобы
 * «запуск в 00:30» не превращался в «21:30 вчерашнего дня».
 */

const MSK_TIME_ZONE = "Europe/Moscow";

const dateTimeFormatter = new Intl.DateTimeFormat("ru-RU", {
  timeZone: MSK_TIME_ZONE,
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

const dateFormatter = new Intl.DateTimeFormat("ru-RU", {
  timeZone: MSK_TIME_ZONE,
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
});

function toDate(value: Date | string): Date {
  return typeof value === "string" ? new Date(value) : value;
}

/** Дата и время в МСК: «07.12.2026, 00:30». */
export function formatMskDateTime(value: Date | string): string {
  return dateTimeFormatter.format(toDate(value));
}

/** Дата в МСК: «07.12.2026». */
export function formatMskDate(value: Date | string): string {
  return dateFormatter.format(toDate(value));
}
