# Пайплайн разработки

Применяется ко всем задачам, кроме однострочных правок без выбора. Пропущенный этап = задача не завершена.

## 1. Опрос — до кода

Задавать уточняющие вопросы, пока не известны: вход, ожидаемый результат, границы и ошибки, что менять запрещено. Ответы зафиксировать в `docs/specs/<task>.md` (или в Issue через GitHub MCP). Не начинать с догадок.

## 2. План и спецификация

План — список пунктов, у каждого проверяемый критерий. `docs/specs/<task>.md` — источник истины на всё время задачи; обновлять его при смене решения. Изучение кода: Serena — символы и ссылки, Semble — смысловой поиск, Context7 — документация библиотек. Документы Next.js брать из `node_modules/next/dist/docs/`, не из памяти модели.

## 3. Тесты — до кода

Спроектировать тесты по спецификации (скилл `test-designer`): вход → ожидаемый выход, включая ошибки и границы. Написать тест, запустить `pnpm test -- <файл>`, убедиться, что он **красный**. Затем писать код, пока тест не станет зелёным; после каждой правки запускать тест самому, читать ошибку, чинить причину, а не симптом. Тесты, написанные после кода, не учитываются — они проверяют то, что агент придумал сам. Перед merge — `test-critic`.

## 4. Оркестратор и изоляция — только для нескольких независимых подзадач

Оркестратор (текущая сессия) режет план на подзадачи, для каждой формулирует критерий проверки и смотрит результат. Исполнители — более дешёвые модели через скиллы `*-delegate`; каждый работает в отдельном worktree (`worktree_create` / `workflow-herdr`). Основную ветку параллельные исполнители не трогают. Для одной задачи — один агент, без worktree.

## 5. Проверка — обязательный гейт

`pnpm gates` (typecheck, lint, test, gitleaks, license, import-graph, rules) должен быть зелёным. Для UI — открыть страницу через Playwright/Browse и пройти реальный сценарий. «Готово, всё работает» без вывода команды не считается.

## 6. Ревью и отправка

Прочитать свой `git diff` целиком, убрать лишнее (при сомнениях — `ponytail-review`). Один коммит = одна логическая единица. PR через GitHub MCP, от Issue, а не от готового решения.

## 7. После merge

CodeBurn — стоимость и токены задачи. В спецификацию дописать, что сломалось и как чинилось.

## What / stack

- `seo-service`, TypeScript ESM, `apps/web` (Next.js `@seo/web`, React, Tailwind), `apps/worker`, `packages/*` (`@seo/*`), `pnpm@12.21.0`, node `>=22.12.0`, `pnpm-workspace.yaml`, `vitest`, `pnpm gates`.
- **Language:** `ru`. No AI slop. Short, factual, verifiable. `checked`/`NOT checked`. no fabrication.

## Commands

- install: `pnpm install`
- build: `pnpm --filter @seo/web build`
- test: `pnpm test`; `pnpm test -- <file>`
- lint: `pnpm lint`
- typecheck: `pnpm typecheck`; `pnpm --filter @seo/web typecheck`
- run: `pnpm web:dev`; `pnpm worker:dev`
- gates: `pnpm gates` (`typecheck`, `lint`, `test`, `gate:gitleaks`, `gate:license`, `gate:import-graph`, `gate:rules`)
- db: `pnpm db:generate`; `pnpm db:migrate`
- PowerShell: `npx.cmd`, `npm.cmd`, `pnpm`; not `npx`/`npm`; no execution policy change.

## Layout

- `apps/web`, `apps/worker`, `packages/*`, `@seo/*`, `docs`, `docs/specs`, `.opencode`, `.agents`, `.serena`, `.github`. See `docs/CONVENTIONS.md`, `docs/AGENT-PROCESS.md`.

## Rules for agents

- plan -> approve -> implement -> verify -> review -> security -> done. `docs/specs/<task>.md`. `test-designer→test-critic`. min diff. no extra scope. no new deps without need. `pnpm gates` green. `@planner`/`@reviewer` read-only.
- no secrets printed; `.env*` read+write allowed; `.env` never committed; `.env.example` no secrets; no print, `.mcp.json`, keys, `.git`. no commit/push/deploy/pay without explicit request. no `--no-verify`, `--force`, `git reset --hard`, `git clean`, `rm`/`Remove-Item`, `db:push --force`. `AGENTS.md`/`.opencode`/`.agents`/`.serena`/`.github` merge not overwrite. no `shortcut` without `shortcut: <limit>, <when to upgrade>`.
- `modern-web-guidance` first for HTML/CSS/client JS; Playwright/Browse. Next.js docs from `node_modules/next/dist/docs/`, not memory. `apps/web/AGENTS.md`. `@seo/web` charts in `apps/web/src/components/charts.tsx` + `apps/web/src/components/ui/chart.tsx`.

## Do not touch / ask first

secrets printed/stored in git/docs/logs, `.mcp.json`, `*.key/.pem/.p12/.pfx`, `.git`, `node_modules`, lockfiles, DB migrations, CI/releases, generated code, API contracts, `shortcut:` items, `opencode.json` secrets, `.ponytail-active`, `.serena`. `.env*` read+write allowed; `.env` never committed.
