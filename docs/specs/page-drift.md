# page_drift_check — дрифт-мониторинг опубликованных страниц

Волна 2, п.5 плана улучшений (конкурент vasinki.ru/ceh/sistema — «дрифт-мониторинг»).

## Цель

Отслеживать самопроизвольные изменения живых страниц после публикации: title,
canonical, description, H1, объём текста, появление noindex, HTTP-статус.

## Дизайн

- **Baseline**: при успешной `content_verify` в `publicationAttempts.response`
  (jsonb) сохраняется снимок: `liveUrl, canonical, title, description, h1[],
  wordCount, pageWordCount, verifiedAt`. Новое хранилище не требуется.
- **Проверка**: job `page_drift_check` (service-lane) — для каждой published
  статьи с `primaryUrl` берёт последний succeeded attempt последней
  published/rolled_back публикации, скачивает страницу через `fetchPage`
  (SSRF-guard, robots.txt на origin, таймауты как у verify), извлекает
  `extractPageFacts`, сравнивает через чистую `diffLivePage`.
- **Результат**: `PageDriftReport` в `run.manifest.pageDrift`
  (checked/skipped/drifted/pages[]). Не блокирует, не шлёт уведомлений
  (v1 — отчёт в манифесте; уведомления — следующий шаг).
- **Запуск**: инструмент `page_drift` (T1, 0 кредитов), payload
  `{projectId, limit≤50}`.

## Критерии сравнения

- title/description/H1[0]: `normalizeText` + lowercase, точное совпадение.
- canonical: нормализация URL (origin+path без хвостовых слэшей, без hash,
  lowercase) — trailing slash и регистр не считаются дрифтом.
- word_count: `pageWordCount` (все слова страницы через `verifyWords`) —
  дрифт при изменении >20%.
- noindex: появление noindex/noxxxx в meta robots или X-Robots-Tag → дрифт.
- status: не-2xx → единственное изменение `status` (остальное не сравниваем).

## Границы

- Страницы без baseline (публикации до этой фичи) → `skipped`.
- Страницы, запрещённые robots.txt → `error: "disallowed by robots.txt"`.
- Ошибки fetch страницы → `error` в элементе pages, job не падает.
- Пагинация: `limit` публикаций-кандидатов на запуск (default 20).
