# GEO-цитируемость статей (Волна 2, п.4)

## Цель

Оценка 0–100 «пригодна ли статья к цитированию в ИИ-ответах» (GEO/AEO) для
каждой контент-версии. Честная rules-based метрика без LLM: детерминированная,
тестируемая, считается на стадии fact_check.

## Где хранится

`content_versions.metadata.geoCitability = { score, breakdown, hints, checkedAt }`.
Миграций нет — metadata уже JSON. Считается в `content_fact_check` handler после
`verifyArticleClaims` (там уже есть article + верифицированные источники).

## Сигналы (сумма 100)

| Сигнал | Макс | Что меряет |
|---|---|---|
| intro_answer | 20 | Ответ-first абзац 30–350 слов |
| structure | 20 | 3–8 разделов H2/H3 |
| citable_blocks | 20 | Списки + FAQ-блоки (цитируемые фрагменты) |
| citations | 15 | Количество citations в статье |
| freshness | 10 | lastmod задан |
| meta | 10 | metaTitle 30–60, metaDescription 70–160 |
| length | 5 | Объём 800–4000 слов |

Каждый сигнал даёт `hints[]` — что улучшить, по-русски.

## UI

- Колонка-чип в списке контента: число + цвет (≥75 зелёный, 50–74 янтарь, <50 красный).
- Детальная страница: breakdown по сигналам + hints.

## Границы

- Не блокирующий: это совет, не gate. Gate `geo_aeo` остаётся как есть.
- Оценка пересчитывается на каждой новой fact_checked версии (refresh, request_changes).
- robots.txt для ИИ-краулеров — отдельная тема (уже есть инструмент ai_bot_access).
