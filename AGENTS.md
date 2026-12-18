# SEO Center

Отвечай по-русски, кратко. Различай проверенное и непроверенное.

## ANCHOR7

Из корня запускай `.\.venv\Scripts\python.exe -m anchor7`. Команды ANCHOR7 ниже и в `docs/AGENT-PROCESS.md` указаны без этого префикса.

Для каждой задачи начни с `handoff list`, при продолжении выполни `handoff resume <имя>`. Перед каждым итоговым ответом выполни `handoff save <имя>` и проверь `handoff resume <имя>`. При `STALE` сверь записи с файлами и доказательствами, обнови и проверь снова. Для параллельных задач используй разные имена.

До проверок и при проблемах с зависимостями запусти `doctor`. Для повседневной приёмки используй `--strict --format json accept --compact`. Порядок проверки доказательств описан в `docs/AGENT-PROCESS.md`.

## Где работать

- TypeScript ESM. `apps/web` — Next.js, `apps/worker` — обработка заданий, `packages/*` — общие пакеты. `packages/skills/skills` содержит методики продукта.
- Для web читай `apps/web/AGENTS.md` и профильный раздел `apps/web/node_modules/next/dist/docs/`. Графики в `apps/web/src/components/charts.tsx` и `ui/chart.tsx`.
- Версии и команды в `package.json`. В PowerShell используй `pnpm.cmd`, `npx.cmd`, `npm.cmd` без изменения execution policy.

## Процесс

Выбери объём работ по риску в `docs/AGENT-PROCESS.md`. Соблюдай `docs/CONVENTIONS.md`. Уточни существенные пробелы во входных данных, результате, границах и ошибках. Для изменения логики сначала воспроизведи проблему тестом. Проверяй UI в Playwright. Перед сдачей кода проверь `pnpm gates`, сборку и свой diff.

## Ограничения

- Секреты не выводить и не сохранять в Git, документах и логах. `.env*` можно читать и менять, `.env` не коммитить, `.env.example` без секретов.
- Только по явному запросу — commit, push, PR, отправка данных, deploy или оплата. Запрещены `--no-verify`, `--force`, `git reset --hard`, `git clean`, `rm`/`Remove-Item`, `db:push --force`.
- Сначала спроси о необратимых действиях и правках `.git`, `.mcp.json`, ключей (`*.key/.pem/.p12/.pfx`), секретов `opencode.json`, `.ponytail-active`, `.serena`, `node_modules`, lockfiles, миграций БД, CI/releases, сгенерированных файлов, API-контрактов и `shortcut:`.
- Правки `AGENTS.md`, `.opencode`, `.agents`, `.serena`, `.github` объединяй с существующими. Сохраняй чужие изменения.
