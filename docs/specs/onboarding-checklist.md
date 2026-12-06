# onboarding-checklist — чеклист запуска проекта

## Цель

На странице проекта (`/projects/[id]`) показывать блок «Запуск проекта»:
5 шагов онбординга, каждый вычисляется из реальных данных проекта.
Блок виден, пока не все шаги выполнены; после — исчезает.

## Шаги и критерии «выполнено»

| # | Шаг | done когда | Ссылка |
|---|---|---|---|
| 1 | Технический аудит | есть прогон со скорами или находками (`scoresRun`/`findingsRun`) | `/scenarios/full_diagnostics?project=` |
| 2 | Семантика | `keywordTotal > 0` | `/scenarios/semantics?project=` |
| 3 | Нейро-видимость | есть нейро-метрики (`neuro.length > 0`) | `/scenarios/neuro_monitoring?project=` |
| 4 | Мониторинг позиций | есть срезы позиций ИЛИ активное расписание `monitoring` | `/projects/{id}/monitoring` |
| 5 | Дайджест | активное расписание `digest_weekly` | `/projects/{id}/monitoring` |

## Реализация

- `apps/web/src/lib/onboarding.ts` — чистая `buildOnboardingSteps(input,
  projectId)`: вход `{hasAudit, keywordCount, hasNeuro, hasPositions,
  activeScheduleKinds}` → массив шагов `{key,title,description,href,done}`.
- `page.tsx`: один доп. запрос `listContentSchedules` (kinds
  monitoring/neuro_monitoring/digest_weekly, includeDisabled=false)
  внутри существующего `withWorkspace`; рендер Section «Запуск проекта»
  перед «Быстрые действия», только если `done < total`. Прогресс
  «N из 5».

## Границы

- Никаких новых таблиц/миграций; только чтение существующих данных.
- Шаги не удаляются из БД — это проекция статуса, а не сущность.
- Расписания считаются только активные/пауза (`includeDisabled=false`).
