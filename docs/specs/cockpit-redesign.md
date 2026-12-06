# cockpit-redesign — редизайн UI под «Приборную панель» (направление A)

Источник: аудит design-system + brandbook `docs/brand-identity/modules/90_SYNTHESIS.md`.
Цель: тёмный cockpit — zinc-фон, один сигнальный emerald-акцент, Inter + tabular-nums,
Badge-система статусов, примитивы Card/Button/Badge/Input.

## Шаги и критерии

- [ ] **0. Токены:** `@theme` в globals.css связывает `--color-muted`, `--color-muted-foreground`,
  `--color-border`, `--color-background`, `--color-card`, `--color-foreground`, `--color-brand`,
  `--color-chart-1..8` → Tailwind-утилиты. Критерий: `text-muted-foreground`, `bg-muted`,
  `border-border` компилируются в CSS (проверка бандла).
- [ ] **1. Тёмная палитра:** zinc-950 фон, zinc-900 поверхности, hairline-границы,
  emerald-акцент. `color-scheme: dark`. Критерий: все страницы тёмные без правок компонентов.
- [ ] **2. Примитивы:** `ui/card.tsx`, `ui/button.tsx`, `ui/badge.tsx`. Миграция топ-страниц.
  Критерий: нет новых ручных `rounded-md border-zinc-200` на мигрированных страницах.
- [ ] **3. Типографика:** Inter (next/font, self-hosted), `tabular-nums`, иерархия
  (h1 `text-2xl`, секции `text-base` medium, лейблы `text-xs`). Критерий: нет переполнений,
  e2e зелёный.
- [ ] **4. Статусы:** Badge для queued/running/failed/succeeded; дельты цветом.
  Критерий: статусы прогонов единообразны.
- [ ] **5. Плотность:** якорная навигация проекта, KPI-воздух, таблицы.
  Критерий: мобильный e2e (390px) зелёный.
- [ ] **6. Финал:** `pnpm gates` зелёный, `pnpm test:e2e` зелёный, коммиты по шагам.

## Границы

- Светлая тема — НЕ в этом релизе (отложена).
- Не трогать API/логику/тесты бизнес-логики; только UI/стили/компоненты.
- CSP не пускать внешние шрифты — Inter только через next/font (self-hosted).
