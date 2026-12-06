# design-pass — адаптив, состояния, polish (по дизайн-чеку)

## Объём

P0: мобильный сайдбар, overflow таблиц, паддинги.
P1: error/not-found/loading boundaries, focus-visible, русские ошибки логина.
P2: иконка-шеврон, tabular-nums, hit-area, единый EmptyState, text-wrap.

## P0

- `app-sidebar.tsx`: на `<md` сайдбар — выдвижная панель (`fixed`,
  `-translate-x-full` → `translate-x-0`), кнопка-бургер `fixed` в
  левом верхнем углу (иконка Menu из lucide), backdrop, закрытие по
  клику на ссылку/фон и при смене pathname. На `md+` — прежний `w-60`.
- `app-shell.tsx`: `main` → `px-4 py-8 sm:px-8`.
- Таблицы без скролла → обёртка `overflow-x-auto`: нейро-метрики и
  таблицы источников на странице проекта, `runs/page.tsx`,
  `runs/[runId]/page.tsx` (SERP + keymap).

## P1

- `app/error.tsx` (client, reset), `app/not-found.tsx`, `app/loading.tsx`
  (скелетон), `projects/[projectId]/loading.tsx`.
- `globals.css`: `:focus-visible` — emerald-кольцо; `h1,h2` —
  `text-wrap: balance`; font-smoothing.
- `login-form.tsx`: маппинг типовых ошибок better-auth на русские.

## P2

- Сайдбар: «▲/▼» → `ChevronDown` с rotate; ссылки `py-1.5` → `py-2`.
- `tabular-nums` на KPI-значениях страницы проекта и цифре в HealthRing.
- Общий `components/empty-state.tsx`; локальный `Empty` страницы проекта
  и inline-заглушка `runs/page.tsx` переводятся на него.

## Не входит

Тёмная тема, редизайн IA страницы проекта, фильтры /results.
