import Link from "next/link";
import type { Route } from "next";
import AppShell from "@/components/app-shell";
import MermaidDiagram from "@/components/mermaid-diagram";
import { requireUser } from "@/lib/session";

export const dynamic = "force-dynamic";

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
  "По кнопке": "bg-zinc-100 text-zinc-700",
  "Автоматом": "bg-emerald-100 text-emerald-800",
  "По кнопке + расписание": "bg-sky-100 text-sky-800",
  "Нужен ключ": "bg-amber-100 text-amber-900",
};

/** Карта системы: из чего состоит SEO-центр и как части связаны. */
export default async function SystemPage() {
  await requireUser();

  return (
    <AppShell>
      <h1 className="text-xl font-semibold text-zinc-900">Как устроена система</h1>
      <p className="mt-1 max-w-3xl text-sm text-zinc-600">
        SEO-центр — платформа, которая ведёт сайт от аудита до публикации и следит за результатом.
        Ниже — все системы целиком: что делает каждая, где она в интерфейсе и когда запускается.
      </p>

      <section className="mt-6">
        <h2 className="text-base font-medium text-zinc-800">Общий поток данных</h2>
        <p className="mt-1 text-sm text-zinc-500">
          Запуск ставит задачу в очередь, worker выполняет её и складывает результат в проект.
          Находки превращаются в план работ, контент проходит гейты, всё вместе мониторится и уходит в отчёты.
        </p>
        <div className="mt-3">
          <MermaidDiagram code={SYSTEM_FLOW} label="Схема: проект, очередь, аудит, семантика, контент, нейро-проверки, мониторинг, отчёты" />
        </div>
      </section>

      <section className="mt-8">
        <h2 className="text-base font-medium text-zinc-800">Путь одной статьи</h2>
        <p className="mt-1 text-sm text-zinc-500">
          Контент — самый длинный конвейер: черновик не публикуется без проверки фактов и решения человека.
        </p>
        <div className="mt-3">
          <MermaidDiagram code={CONTENT_FLOW} label="Схема: жизненный цикл статьи от плана до публикации" />
        </div>
      </section>

      <section className="mt-8">
        <h2 className="text-base font-medium text-zinc-800">Системы</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {SYSTEMS.map((system) => (
            <div key={system.name} className="rounded-lg border border-zinc-200 bg-white p-4">
              <div className="flex items-start justify-between gap-3">
                <h3 className="text-sm font-medium text-zinc-900">{system.name}</h3>
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${MODE_STYLES[system.mode]}`}>
                  {system.mode}
                </span>
              </div>
              <p className="mt-2 text-sm text-zinc-600">{system.what}</p>
              <Link
                href={system.href as Route}
                className="mt-2 inline-block text-xs font-medium text-emerald-700 hover:underline"
              >
                {system.where} →
              </Link>
            </div>
          ))}
        </div>
      </section>

      <section className="mt-8 rounded-lg border border-zinc-200 bg-zinc-50 p-4">
        <h2 className="text-sm font-medium text-zinc-800">Что значит «режим»</h2>
        <ul className="mt-2 space-y-1 text-sm text-zinc-600">
          <li><span className="font-medium text-zinc-800">По кнопке</span> — запускаете сами с экрана инструмента или проекта.</li>
          <li><span className="font-medium text-zinc-800">Автоматом</span> — ставится в очередь по расписанию или как следствие другого прогона.</li>
          <li><span className="font-medium text-zinc-800">По кнопке + расписание</span> — можно и вручную, и по cron-расписанию проекта.</li>
          <li><span className="font-medium text-zinc-800">Нужен ключ</span> — для части данных требуется внешний API-ключ (Wordstat, Метрика, LLM).</li>
        </ul>
      </section>
    </AppShell>
  );
}
