# Спека: формализация пайплайнов-оркестратора (pipeline-formalization)

## Цель

Маркетолог собирает повторяемый сценарий из кубиков (tools) без кода:
«еженедельный SEO-чек» = crawl → rules → positions → report. Сейчас
`pipeline_orchestrator` исполняет materialized units, но сценарии заданы
кодом/JSON разрозненно. Нужен декларативный слой: именованный пайплайн,
шаги с зависимостями, retry/resume, версионирование.

## Вход / результат

- Вход: `packages/tools` registry + существующий `pipeline_orchestrator`
  (units, dependencies, lease, retry) + `skills` сметы.
- Результат: `pipelines` как сущность БД (или расширение skills):
  name, version, steps[{toolId, inputTemplate, dependsOn, condition?}],
  triggers (manual/schedule/external). Запуск → orchestrator строит units
  из шагов, материализует зависимости.

## Границы

- Не новый движок очереди — поверх существующего orchestrator/units.
- Условия шагов — минимальные: `onSuccess`/`onFailure`/`skipIf` по
  manifest-полям (не Turing-complete DSL).
- Не ломаем существующие pipeline_orchestrator-запуски: новый слой —
  обёртка, старые runs не трогаем.
- Версионирование: изменённый пайплайн → новый version, старые runs
  ссылаются на свою версию (как prompt_version у LLM).

## Дизайн

1. **Схема пайплайна** (jsonb в `pipelines` таблице или skills-расширение):
   ```json
   { "name": "weekly-seo", "version": 3,
     "steps": [
       {"id":"crawl","tool":"quick_audit","input":{"url":"{{project.domain}}"}},
       {"id":"pos","tool":"serp_position_check","dependsOn":["crawl"],
        "input":{"keywordSetId":"{{project.primarySet}}"}},
       {"id":"report","tool":"report_render","dependsOn":["pos","crawl"]}
     ]}
   }
   ```
   `{{...}}` — шаблоны из контекста проекта/run (как template-merge в charts spec).
2. **Executor**: `pipeline_orchestrator` учится читать `pipelines`-шаги →
   units с dependsOn-графом; topo-sort, материализация по мере готовности
   deps (частично уже есть — расширить).
3. **UI**: конструктор сценариев — список шагов, порядок, условия;
   «запустить сейчас» + опциональный schedule (поверх monitoring schedules).
4. **Resume**: failed step → retry только его и зависимых (units уже
   lease-able; добавить propagate-cancel downstream).

## Приёмка

- Тесты: topo-sort, dependsOn-материализация, skipIf-условия, версия
  пайплайна в run.manifest, resume после fail.
- e2e: пайплайн из 3 шагов на проекте → units созданы, deps соблюдены,
  финальный report есть.
- `pnpm gates` зелёный.

## Оценка

~3 дня: схема+таблица + executor-расширение + UI-конструктор (минимум) + тесты.
Самая сложная из P2 — поэтому последней.
