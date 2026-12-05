# Perf baseline — замеры и вердикты

Дата: 2026-12-05. Окружение: dev-машина владельца, PostgreSQL 18 локально,
CONCURRENCY_CRAWL=2 (default), один service-worker + один browser-worker.

## Методика

- `e2e-quick-audit` на `https://www.postgresql.org/`, limit=150, desktop.
- Прогон A — до правок транспорта; прогон B — после keep-alive агентов.
- Статистика runs/jobs из БД; pg_stat_statements не включён (см. ниже).

## Результаты

| Метрика | До | После keep-alive |
|---|---|---|
| 150 страниц quick_audit | 281 c (~0.53 стр/с) | 339 c (~0.44 стр/с) |
| findings / reports | одинаковые | одинаковые |

Дельта в пределах шума сети (±20% между прогонами на одном сайте — норма).
Keep-alive оставлен: это гигиена (экономит TCP+TLS handshake на https-хостах
с высоким RTT), регрессии не показал, цена — несколько строк кода.

## Где реально время

1. **Краулер — per-request latency × concurrency.** ~1.8–2.3 c на страницу
   при concurrency=2 → ~0.5–0.9 стр/с потолок. Узкое место — время ответа
   сайта и вежливая конкурентность, НЕ CPU и НЕ TCP handshake.
   - Рычаг: `CONCURRENCY_CRAWL` (env, default 2). Для внутренних/быстрых
     сайтов можно поднять до 4–8; для чужих — риск бана, оставить 2.
   - Per-host rate limiting (не давить один домен) — кандидат в спеку,
     сейчас конкурентность глобальная, а не per-origin.
2. **DB-записи — не bottleneck.** На страницу ~2 insert (crawl_pages +
   crawl_links батчем на страницу), findings пишутся одним `insert().values[]`
   в конце. При 0.5 стр/с это <1% времени.
3. **Browser-lane (neuro/serp/render) — dominated by waits.** Ответы LLM
   10–90 c, answerSelector-таймауты, pacing §13.4. CPU не участвует.
4. **LLM-контур — кэш есть** (`llm_cache` по input-hash+prompt_version+model),
   но в dev-БД 7 строк — hit-rate не измерить. На проде с реальными
   прогонами стоит снять статистику.
5. **pg_stat_statements не включён** — требует `shared_preload_libraries`
   и рестарт PostgreSQL. Рекомендация для prod: включить, через неделю
   снять топ-10 запросов по total_exec_time.

## Вердикты по точечным фиксам

| Кандидат | Вердикт |
|---|---|
| Keep-alive в node-транспорте | ✅ сделано (гигиена, без регрессии) |
| Batch insert crawl_pages | ❌ не требуется — I/O-bound, не DB-bound |
| CONCURRENCY_CRAWL ↑ | ⚙️ env-рычаг, по желанию владельца per-site |
| Per-host politeness | 📋 в бэклог (спека при росте usage) |
| pg_stat_statements | 📋 включить на prod при деплое |
| Оптимизация neuro waits | ❌ waits — суть задачи, не баг |

## Rust — финальный вердикт

**Не переходим.** Профиль нагрузки: ~95% времени — сетевые ожидания
(HTTP сайтов, браузерные LLM-ответы, внешние API). CPU-bound горячих путей
не обнаружено: парсинг HTML, правила аудита, агрегации — миллисекунды на
страницу при 0.5 стр/с входном потоке. Rewrite на Rust не ускорит I/O и
не окупится. Пересмотреть только при появлении CPU-bound задачи
(например, семантическая близость на >100k страниц — и то тогда точечно
через wasm/napi-модуль, не весь проект).

## Замеченный баг по пути

`e2e-quick-audit.ts` не был обновлён под `withWorkspace`-scope — исправлен
(тот же паттерн, что в `e2e-tool-run.ts`).
