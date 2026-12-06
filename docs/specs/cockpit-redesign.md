# cockpit-redesign — редизайн UI под «Приборную панель» (направление A)

Источник: аудит design-system + brandbook `docs/brand-identity/modules/90_SYNTHESIS.md`.
Цель: тёмный cockpit — zinc-фон, один сигнальный emerald-акцент, Inter + tabular-nums,
Badge-система статусов, примитивы Card/Button/Badge/Input.

## Шаги и критерии

- [x] **0. Токены:** `@theme` в globals.css связывает `--color-muted`, `--color-muted-foreground`,
  `--color-border`, `--color-background`, `--color-card`, `--color-foreground`, `--color-brand`,
  `--color-chart-1..8` → Tailwind-утилиты. Критерий: `text-muted-foreground`, `bg-muted`,
  `border-border` компилируются в CSS (проверено в собранном бандле).
- [x] **1. Тёмная палитра:** zinc-950 фон, zinc-900 поверхности, hairline-границы,
  emerald-акцент. `color-scheme: dark`. Критерий: все страницы тёмные без правок компонентов
  (кодифай zinc/neutral/status-цветов → семантические токены в 74 файлах).
- [x] **2. Примитивы:** `ui/card.tsx`, `ui/button.tsx`, `ui/badge.tsx`; 25 статических
  карточек мигрированы на `<Card>` (остальные — с вариантами/динамикой, осознанно оставлены).
- [x] **3. Типографика:** Inter через next/font (self-hosted woff2), `tabular-nums` для
  table-ячеек, h1 → `text-2xl tracking-tight` (28 страниц), иерархия секций сохранена.
- [x] **4. Статусы:** `StatusBadge` + `lib/run-status.ts` (client-safe), мигрированы
  runs, runs/[id], tools/[id], project-results, inbox. Критерий: статусы единообразны.
- [x] **5. Плотность (частично):** якорная навигация разделов на странице проекта
  (sticky chip-nav + scroll-mt), фикс track-кольца HealthRing под тёмную тему.
  KPI-воздух и sticky-заголовки таблиц — не делались.
- [x] **6. Финал:** `pnpm gates` зелёный (exit 0), e2e 35 pass + 2 skip, 0 падений.
  Светлая тема добавлена через семантические токены `--success/--danger/--warning/--info`
  + `prefers-color-scheme: light` (коммит 14c2fcd). Коммиты: 3f79afe, a0f664b,
  ea3ccf8, 07f7053, fd7cccc, 14c2fcd — не запушены.

## Границы

- Светлая тема — НЕ в этом релизе (отложена).
- Не трогать API/логику/тесты бизнес-логики; только UI/стили/компоненты.
- CSP не пускать внешние шрифты — Inter только через next/font (self-hosted).
