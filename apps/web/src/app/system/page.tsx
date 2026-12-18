import Link from "next/link";
import type { Route } from "next";
import { listAccessibleProjects, listContentSchedules } from "@seo/db";
import AppShell from "@/components/app-shell";
import MermaidDiagram from "@/components/mermaid-diagram";
import { describeCron } from "@/lib/cron-view";
import { getDb, withWorkspace } from "@/lib/db";
import { requireUser } from "@/lib/session";
import { Card } from "@/components/ui/card";

export const dynamic = "force-dynamic";

const SCHEDULE_KIND_LABELS: Record<string, string> = {
  content_produce: "производство статьи",
  content_release: "публикация / откат",
  monitoring: "мониторинг проекта",
  neuro_monitoring: "нейро-мониторинг",
  digest_weekly: "еженедельный дайджест",
};

const SCHEDULE_STATUS_LABELS: Record<string, string> = {
  active: "активно",
  paused: "пауза",
  disabled: "отключено",
};

const SYSTEM_FLOW = `graph TD
  P["Проект: домен, регион, интеграции"] --> R["Запуск: инструмент или сценарий"]
  R --> Q["Очередь → worker выполняет задачу"]
  Q --> A["Аудит и краулинг сайта"]
  Q --> S["Семантика и анализ спроса"]
  Q --> C["Производство статьи"]
  Q --> N["Нейро-проверки GEO"]
  A --> F["Находки → план работ"]
  S --> F
  C --> G["Гейты качества → ревью → публикация"]
  N --> M["Нейро-метрики по движкам"]
  F --> D["Мониторинг и расписания"]
  G --> D
  M --> D
  D --> O["Отчёты: DOCX и еженедельный дайджест"]`;

const CONTENT_FLOW = `flowchart LR
  A["План"] --> B["Бриф по топу выдачи"]
  B --> C["Черновик"]
  C --> D["Проверка фактов и гейты"]
  D --> E{"Ревью человека"}
  E -->|"отклонить"| C
  E -->|"утвердить"| F["PR в репозиторий сайта"]
  F --> G["Проверка живой страницы"]
  G --> H["Опубликована"]`;

type Mode = "По кнопке" | "Автоматом" | "По кнопке + расписание" | "Нужен ключ";

interface SystemCard {
  name: string;
  what: string;
  where: string;
  href: string;
  mode: Mode;
}

const SYSTEMS: SystemCard[] = [
  {
    name: "Проекты",
    what: "Сайт, домен, регион Яндекса, устройство по умолчанию. Всё остальное работает внутри проекта.",
    where: "Проекты",
    href: "/projects",
    mode: "По кнопке",
  },
  {
    name: "Семантика и спрос",
    what: "Ключевые слова, частотность Wordstat, кластеры, анализ спроса и ТОП-10. Показывает, что реально ищут люди.",
    where: "Проект → семантика",
    href: "/tools",
    mode: "Нужен ключ",
  },
  {
    name: "Аудит и краулинг",
    what: "Обход сайта, технические проверки, находки с приоритетами, оценки SEO/GEO/AEO по прогонам.",
    where: "Проект → обзор",
    href: "/tools",
    mode: "По кнопке",
  },
  {
    name: "План работ",
    what: "TO DO из находок аудита: что чинить, кому назначить, срок. Закрывается по мере прогонов.",
    where: "Проект → план работ",
    href: "/tools",
    mode: "Автоматом",
  },
  {
    name: "Контент",
    what: "Статьи от плана до публикации: бриф по топу, черновик, проверка фактов, ручное ревью, PR на сайт.",
    where: "Проект → контент",
    href: "/tools",
    mode: "По кнопке + расписание",
  },
  {
    name: "Мониторинг",
    what: "Позиции, трафик Метрики, нейро-метрики, расписания прогонов и дайджест. Показывает, что изменилось.",
    where: "Проект → мониторинг",
    href: "/tools",
    mode: "Автоматом",
  },
  {
    name: "Нейро-видимость (GEO)",
    what: "Проверки упоминаний бренда и цитирований сайта в ИИ-движках (Яндекс, ChatGPT, Gemini и др.) по наборам промптов.",
    where: "Проект → мониторинг",
    href: "/tools",
    mode: "По кнопке + расписание",
  },
  {
    name: "Результаты и отчёты",
    what: "DOCX-отчёт проекта, еженедельный дайджест, история всех прогонов и их оценок.",
    where: "Проект → результаты",
    href: "/runs",
    mode: "По кнопке + расписание",
  },
  {
    name: "Интеграции",
    what: "REST API v1 и MCP-сервер: доступ к проектам и данным для скриптов и AI-агентов.",
    where: "API и MCP",
    href: "/integrations",
    mode: "По кнопке",
  },
  {
    name: "Команда и доступ",
    what: "Пользователи, роли, привязка проектов, API-ключи со scopes и лимитами.",
    where: "Настройки / админка",
    href: "/settings",
    mode: "По кнопке",
  },
];

const MODE_STYLES: Record<Mode, string> = {
  "По кнопке": "bg-muted text-foreground/80",
  "Автоматом": "bg-success/10 text-success",
  "По кнопке + расписание": "bg-info/10 text-info",
  "Нужен ключ": "bg-warning/10 text-warning",
};

/** Карта системы: из чего состоит SEO-центр и как части связаны. */
export default async function SystemPage() {
  const user = await requireUser();
  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };

  const { schedules, projectNames } = await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const projects = await listAccessibleProjects(db, actor);
    const allowed = new Set(projects.map((project) => project.id));
    const names = new Map(projects.map((project) => [project.id, project.name]));
    const rows = await listContentSchedules(db, actor, { includeDisabled: true, limit: 500 });
    const schedules = rows
      .filter((schedule) => allowed.has(schedule.projectId))
      .map((schedule) => ({
        id: schedule.id,
        projectId: schedule.projectId,
        kind: schedule.kind,
        cron: schedule.cron,
        timezone: schedule.timezone,
        status: schedule.status,
        nextRunAt: schedule.nextRunAt,
      }))
      .sort((a, b) => a.nextRunAt.getTime() - b.nextRunAt.getTime());
    return { schedules, projectNames: names };
  });

  return (
    <AppShell>
      <h1 className="text-2xl font-semibold tracking-tight text-foreground">Как устроена система</h1>
      <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
        SEO-центр — платформа, которая ведёт сайт от аудита до публикации и следит за результатом.
        Ниже — все системы целиком: что делает каждая, где она в интерфейсе и когда запускается.
      </p>

      <section className="mt-6">
        <h2 className="text-base font-medium text-foreground/90">Общий поток данных</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Запуск ставит задачу в очередь, worker выполняет её и складывает результат в проект.
          Находки превращаются в план работ, контент проходит гейты, всё вместе мониторится и уходит в отчёты.
        </p>
        <div className="mt-3">
          <MermaidDiagram code={SYSTEM_FLOW} label="Схема: проект, очередь, аудит, семантика, контент, нейро-проверки, мониторинг, отчёты" />
        </div>
      </section>

      <section className="mt-8">
        <h2 className="text-base font-medium text-foreground/90">Путь одной статьи</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Контент — самый длинный конвейер: черновик не публикуется без проверки фактов и решения человека.
        </p>
        <div className="mt-3">
          <MermaidDiagram code={CONTENT_FLOW} label="Схема: жизненный цикл статьи от плана до публикации" />
        </div>
      </section>

      <section className="mt-8">
        <h2 className="text-base font-medium text-foreground/90">Системы</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {SYSTEMS.map((system) => (
            <Card key={system.name} className="rounded-lg border border-border bg-card p-4">
              <div className="flex items-start justify-between gap-3">
                <h3 className="text-sm font-medium text-foreground">{system.name}</h3>
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${MODE_STYLES[system.mode]}`}>
                  {system.mode}
                </span>
              </div>
              <p className="mt-2 text-sm text-muted-foreground">{system.what}</p>
              <Link
                href={system.href as Route}
                className="mt-2 inline-block text-xs font-medium text-success hover:underline"
              >
                {system.where} →
              </Link>
            </Card>
          ))}
        </div>
      </section>

      <section className="mt-8">
        <h2 className="text-base font-medium text-foreground/90">Ритм системы</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Все активные расписания по вашим проектам: что, когда и как часто запускается.
        </p>
        {schedules.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">
            Расписаний пока нет — создайте их в разделе «Мониторинг» проекта.
          </p>
        ) : (
          <Card className="mt-3 overflow-x-auto rounded-lg border border-border bg-card">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <th className="px-4 py-2.5 font-medium">Проект</th>
                  <th className="px-4 py-2.5 font-medium">Что запускает</th>
                  <th className="px-4 py-2.5 font-medium">Расписание</th>
                  <th className="px-4 py-2.5 font-medium">Статус</th>
                  <th className="px-4 py-2.5 font-medium">Следующий запуск</th>
                </tr>
              </thead>
              <tbody>
                {schedules.map((schedule) => (
                  <tr key={schedule.id} className="border-b border-border last:border-0">
                    <td className="px-4 py-2.5 text-foreground/90">
                      {projectNames.get(schedule.projectId) ?? "Проект"}
                    </td>
                    <td className="px-4 py-2.5 text-foreground/80">
                      {SCHEDULE_KIND_LABELS[schedule.kind] ?? schedule.kind}
                    </td>
                    <td className="px-4 py-2.5 text-foreground/80">
                      {describeCron(schedule.cron)}
                      <span className="block text-xs text-muted-foreground">{schedule.timezone}</span>
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] ${
                          schedule.status === "active"
                            ? "bg-success/10 text-success"
                            : schedule.status === "paused"
                              ? "bg-warning/10 text-warning"
                              : "bg-muted text-muted-foreground"
                        }`}
                      >
                        {SCHEDULE_STATUS_LABELS[schedule.status] ?? schedule.status}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-foreground/80">
                      {new Intl.DateTimeFormat("ru-RU", {
                        day: "2-digit",
                        month: "2-digit",
                        year: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                        timeZone: schedule.timezone,
                      }).format(schedule.nextRunAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}
      </section>

      <section className="mt-8 rounded-lg border border-border bg-muted p-4">
        <h2 className="text-sm font-medium text-foreground/90">Что значит «режим»</h2>
        <ul className="mt-2 space-y-1 text-sm text-muted-foreground">
          <li><span className="font-medium text-foreground/90">По кнопке</span> — запускаете сами с экрана инструмента или проекта.</li>
          <li><span className="font-medium text-foreground/90">Автоматом</span> — ставится в очередь по расписанию или как следствие другого прогона.</li>
          <li><span className="font-medium text-foreground/90">По кнопке + расписание</span> — можно и вручную, и по cron-расписанию проекта.</li>
          <li><span className="font-medium text-foreground/90">Нужен ключ</span> — для части данных требуется внешний API-ключ (Wordstat, Метрика, LLM).</li>
        </ul>
      </section>
    </AppShell>
  );
}
