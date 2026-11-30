export interface EditorialItem {
  id: string;
  slug: string;
  primaryUrl: string | null;
  status: string;
  ownerId: string;
  updatedAt: Date;
}

export interface EditorialSchedule {
  id: string;
  itemId: string | null;
  kind: string;
  status: string;
  nextRunAt: Date | null;
}

export interface EditorialRow {
  itemId: string | null;
  scheduleId: string | null;
  title: string;
  status: string;
  owner: string;
  date: string | null;
  state: string;
  kind: string;
}

export function buildEditorialCalendar(input: {
  items: readonly EditorialItem[];
  schedules: readonly EditorialSchedule[];
  assignees: ReadonlyArray<{ id: string; name: string }>;
}): EditorialRow[] {
  const owners = new Map(input.assignees.map((entry) => [entry.id, entry.name]));
  const byItem = new Map(input.items.map((item) => [item.id, item]));
  const schedulesByItem = new Map<string, EditorialSchedule[]>();
  const scheduleOnly: EditorialRow[] = [];
  for (const schedule of input.schedules) {
    if (!schedule.itemId || !byItem.has(schedule.itemId)) {
      scheduleOnly.push({
        itemId: schedule.itemId,
        scheduleId: schedule.id,
        title: schedule.itemId ? "Материал недоступен" : schedule.kind === "content_release" ? "Релиз контента" : "Производство контента",
        status: schedule.status,
        owner: "Не назначен",
        date: schedule.nextRunAt?.toISOString().slice(0, 10) ?? null,
        state: schedule.status === "active" ? "Запланировано" : schedule.status === "paused" ? "Пауза" : "Отключено",
        kind: schedule.kind,
      });
      continue;
    }
    const list = schedulesByItem.get(schedule.itemId) ?? [];
    list.push(schedule);
    schedulesByItem.set(schedule.itemId, list);
  }

  const rows: EditorialRow[] = input.items.map((item) => {
    const schedule = (schedulesByItem.get(item.id) ?? [])
      .filter((entry) => entry.status === "active" && entry.nextRunAt !== null)
      .sort((left, right) => left.nextRunAt!.getTime() - right.nextRunAt!.getTime())[0] ?? null;
    const paused = (schedulesByItem.get(item.id) ?? []).some((entry) => entry.status === "paused");
    return {
      itemId: item.id,
      scheduleId: schedule?.id ?? null,
      title: item.slug,
      status: item.status,
      owner: owners.get(item.ownerId) ?? "Не назначен",
      date: schedule?.nextRunAt?.toISOString().slice(0, 10) ?? null,
      state: schedule ? "Запланировано" : paused ? "Пауза" : "Без срока",
      kind: schedule?.kind ?? "production",
    };
  });
  rows.push(...scheduleOnly);
  const rank = (row: EditorialRow) => row.state === "Запланировано" ? 0 : row.state === "Пауза" ? 1 : 2;
  return rows.sort((left, right) => {
    const byState = rank(left) - rank(right);
    if (byState !== 0) return byState;
    if (left.date === null && right.date === null) return left.title.localeCompare(right.title);
    if (left.date === null) return 1;
    if (right.date === null) return -1;
    return left.date.localeCompare(right.date) || left.title.localeCompare(right.title);
  });
}
