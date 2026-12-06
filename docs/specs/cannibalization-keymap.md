# Keymap «страница ↔ ключи» в каннибализации

Волна 2, п.6 плана улучшений (конкурент vasinki.ru/ceh/sistema — «реестр
страница↔ключи + еженедельный аудит + белый список ложных»).

## Что уже было

- `cannibalization` job: multi_url / ranking_switch / multi_target → TO DO.
- `ignored`-статус задачи с обязательной причиной — «белый список» уже есть:
  upsert не перетирает ручное решение.
- `getContentPreflightConflicts` — гард при создании контента (URL, кластер).

## Что добавлено

- `buildKeywordKeymap()` в `@seo/core/linking/cannibalization`: чистая функция,
  реестр URL → ключи. Источники: последний срез каждой серии
  (keyword+engine+region+device) в окне, где `ourUrls` в пределах topDepth
  (`inSerpTop`, `position`), плюс `keyword_targets` (`isTarget`,
  `isPrimaryTarget`). Target-only записи добирают фразу из срезов окна.
- `CannibalizationReport.keymap` — пишется в manifest запуска.
- Страница `/runs/[runId]`: секции «Каннибализация и keymap» (счётчики,
  конфликты, таблица keymap) и «Дрифт страниц» (отчёт page_drift_check).

## Границы

- Keymap — снимок на момент прогона, не персистентный реестр: история —
  в прошлых запусках.
- Позиции вне окна и глубже topDepth в keymap не попадают.
