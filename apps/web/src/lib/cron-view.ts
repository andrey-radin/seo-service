const WEEKDAYS = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function timeLabel(minute: string, hour: string): string | null {
  if (!/^\d{1,2}$/.test(minute) || !/^\d{1,2}$/.test(hour)) return null;
  const h = Number(hour);
  const m = Number(minute);
  if (h > 23 || m > 59) return null;
  return `${pad(h)}:${pad(m)}`;
}

function weekdayLabel(day: string | undefined): string | null {
  if (day === undefined) return null;
  const normalized = day === "7" ? "0" : day;
  if (!/^\d$/.test(normalized)) return null;
  const index = Number(normalized);
  return index >= 0 && index <= 6 ? (WEEKDAYS[index] ?? null) : null;
}

/** Человекочитаемое описание cron-выражения; сложные случаи возвращают исходную строку. */
export function describeCron(cron: string): string {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return cron;
  const [minute = "", hour = "", dayOfMonth = "*", month = "*", dayOfWeek = "*"] = parts;

  if (month !== "*") return cron;

  const time = timeLabel(minute, hour);

  if (dayOfMonth === "*" && dayOfWeek === "*") {
    if (time) return `каждый день в ${time}`;
    if (/^\*\/\d+$/.test(hour) && /^\d+$/.test(minute)) {
      return `каждые ${hour.slice(2)} ч в ${pad(Number(minute))} мин`;
    }
    if (/^\*\/\d+$/.test(minute) && hour === "*") {
      return `каждые ${minute.slice(2)} мин`;
    }
    return cron;
  }

  if (dayOfMonth === "*" && dayOfWeek !== "*") {
    if (!time) return cron;
    const days = dayOfWeek.split(",").map(weekdayLabel);
    if (days.some((day) => day === null)) return cron;
    const unique = [...new Set(days as string[])];
    if (unique.length === 7) return `ежедневно в ${time}`;
    return `${unique.join(", ")} в ${time}`;
  }

  if (dayOfMonth !== "*" && dayOfWeek === "*") {
    if (!time || !/^\d{1,2}$/.test(dayOfMonth)) return cron;
    const dom = Number(dayOfMonth);
    if (dom < 1 || dom > 31) return cron;
    return `${dom}-го числа каждого месяца в ${time}`;
  }

  return cron;
}
