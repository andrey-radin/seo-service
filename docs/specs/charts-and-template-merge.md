# charts-and-template-merge

Источник истины задачи. **checked** = прочитано/вывод команды; **inferred**; **UNVERIFIED**; **not-done**; **NOT checked**.

## 1. Ввод / ожидаемый результат / границы / ошибки / что запрещено

- **Ввод:** запрос `Сделай графики целиком, и остальное что предлагаешь тоже. Изначально напиши план`; затем `Делай, зафиксируй план в документе, чтобы не хранить его только в контейнере, и приступай`.
- **Ожидаемый результат:** план в `docs/specs/charts-and-template-merge.md`; **full chart system**; §1 merge шаблона; §3 `ai-repo-safety`; **tests-first**; `pnpm gates`; review; `git diff`; no push/commit.
- **Charts scope:** `apps/web/src/components/ui/chart.tsx` + `apps/web/src/components/charts.tsx` + `recharts`; `ChartContainer`, `ChartTooltip`, `ChartTooltipContent`, `ChartLegend`, `ChartLegendContent`, `ChartConfig`; `TrendChart`, `BarsChart`, `DonutChart`, `RadarView`, `Sparkline`, `RankedBars`, `Heatmap`, `TickGauge`, `ScoreRing`, `StackedBar`, `LegendList`, `CHART_COLORS`, `Series`, `ValueFormat`, `fmt`.
- **`world-map`/`sankey` (`d3-*`, `world-atlas`, `topojson-client`): NOT implemented** — no approved data; **UNVERIFIED**. Not extra scope. **`ScoreRing` parity**; no replacing existing `HealthRing` unless tested.
- **Границы:** `@seo/web`, `apps/web/src`, `apps/web/package.json`, `pnpm-lock.yaml`, `apps/web/src/app/globals.css`, `apps/web/src/lib/utils.ts`, `apps/web/src/components/**`; `AGENTS.md`, `apps/web/AGENTS.md`, `.opencode`, `.agents`, `.serena`, `.github`, `docs`, `.gitignore`, `.env.example`; merge.
- **Ошибки:** empty data; nulls; `NaN`; total=0; `max-min=0`; `value<0`/`>100`; `value` null; unknown; no color; `values.length<2`; no `onSelect`; no `onCellClick`; loading/empty/error preserved; no backend change.
- **Запрещено менять:** `.env*`, `.mcp.json`, keys, `.git`, `.git/**`, `node_modules`, `.next`, `dist`, `out`, `next-env.d.ts`, `tsconfig.tsbuildinfo`, `opencode.json` (секрет `provider.plusvibe.options.apiKey`, **не печатать/не копировать/не перезаписывать**), colleague `autoseo-ro`, template read-only, generated, secrets.
- **no `git push`, no `git commit`, no PR, no `deploy`/`publish`, no `--no-verify`, no `--force`, no `git reset --hard`, no `git clean`, no `rm`/`Remove-Item`, no `db:push --force`.**
- **PowerShell:** `npx.cmd`, `npm.cmd`, `pnpm`, `py -3`; not `npx`/`npm`; not change execution policy.
- **no new deps** кроме `recharts@^3.8.0`.
- **merge, not overwrite.**

## 2. План + проверяемый критерий

1. **Spec** — этот файл; **OK:** `docs/specs/charts-and-template-merge.md`; update on change.
2. **§1 `AGENTS.md`** — append; **OK:** `Language: ru`, project, commands `pnpm install`, `pnpm --filter @seo/web build`, `pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm web:dev`, `pnpm worker:dev`, `pnpm gates`, `pnpm db:generate`, `pnpm db:migrate`, layout, no-slop/honesty/no-secrets/no-push, `plan->approve->implement->verify->review->security->done`, `test-designer→test-critic`, `pnpm gates`, `@planner`/`@reviewer` read-only, `@implementer`/`@tester`; not overwrite.
3. **`.opencode/opencode.json`** — `default_agent=orchestrator`, `instructions=["docs/CONVENTIONS.md"]`, `skills=[".opencode/skills",".agents/skills","~/.agents/skills"]`, `permissions`+`policies`; no `providers`, no `mcp`, no `ponytail`, no secrets; hard-deny `.env*`,`.mcp.json`,keys,`.git`,force-push,`git reset --hard`,`git clean`,`rm`,`Remove-Item`,`del`,`git commit`,`git push`,`deploy`,`publish`,`--no-verify`; `external_directory` ask. **not** duplicate my root `opencode.json`.
4. **`.opencode/agents`** — `orchestrator`, read-only `planner`, read-only `reviewer`, `implementer`, `tester`.
5. **`.opencode/commands`** — `/quest`, `/plan`, `/review`, `/verify`, `/ship`.
6. **`.opencode/skills` + `.agents/skills`** — README; not mass install; `skills-lock.json` only if `npx.cmd skills`.
7. **`.serena/project.yml`** — `project_name:"seo-service"`; `language_servers:[typescript]`; not overwrite.
8. **`.github/workflows/ci.yml`** — keep real; not red scaffold. **`.github/PULL_REQUEST_TEMPLATE.md`.**
9. **`docs/CONVENTIONS.md` + `docs/AGENT-PROCESS.md`.**
10. **`.gitignore`** — append `.env`,`.env.*`,`!.env.example`,keys,`node_modules`,`.serena`,`.serena/memories`,`.ponytail-active`,`opencode.json`. **not remove**. Note `.serena/project.yml` tracked vs `.serena` ignore; no `git rm`.
11. **Charts tests-first** — write `apps/web/src/components/charts.test.tsx`, `pnpm test -- apps/web/src/components/charts.test.tsx`, **red**, then code, **green**, `test-critic`.
12. **Charts impl** — `recharts`, `cn`, CSS vars; no d3; no backend; no `world-map`/`sankey`.
13. **§3 `ai-repo-safety`** — `scan`, `gate --when commit`, `install-hooks`, `pnpm gate:gitleaks`, `SkillSpector scan --no-llm`, `pnpm audit`. **Stop+rotation secret.**
14. **Gates** — `pnpm install`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm --filter @seo/web typecheck`, `pnpm --filter @seo/web build`, **`pnpm gates`**, `test-designer→test-critic`, `@reviewer`, `ponytail-review`, `ai-repo-safety`, Playwright/Browse, `modern-web-guidance`, `git diff`.
15. **Report** — `done/not-done/checked/NOT checked/risks`, minimal diff, no fabrication.
16. **§7 after merge** — что сломалось/как чинилось; **CodeBurn**.

## 3. test-designer → test-critic

`test-designer` **not run tests**; test cases in `charts.test.tsx`. `test-critic` **not passed yet**. 

- `fmt`: null/`NaN`→`—`; `percent`,`compact`,`currency`,`decimal`,`number`.
- `Sparkline`: `values.length<2`→empty `h-9`; no `<path>`; `max-min||1`; no `NaN`; gradient; `vectorEffect`.
- `ScoreRing`: clamp 0-100; `strokeDashoffset`; `tabular`; `label`; no `NaN`.
- `TickGauge`: clamp; `ticks=36`; `active`; no `NaN`.
- `StackedBar`: `total||1`; `value>0`; width; `title`; no `NaN`.
- `RankedBars`: `max` fallback; `Math.max(2,…)`; `fmt`; `sub`/`right`; `onSelect`; disabled.
- `Heatmap`: `max` fallback `1`; null→`—`; `color-mix`; `onCellClick`; disabled; `rowHeader`.
- `LegendList`: `fmt`; swatch; `truncate`.
- `TrendChart`: empty; nulls; `connectNulls`; `stacked`; `markers`; dual-axis; `type`; no `NaN`; no crash.
- `BarsChart`: empty; `horizontal`; `stacked`; `xKey`; `barSize`; `radius`.
- `DonutChart`: empty; `total=0`; `center`; `color`; `format`.
- `RadarView`: empty; `axisKey`; `series`.
- `ChartContainer`: `config`; `--color-key`; `useId` sanitize; `ResponsiveContainer`; no crash.
- **existing KEEP:** `project-results.test.tsx`, `monitoring-schedules.test.tsx`, etc.
- **not tested:** Playwright; accessibility; `world-map`; `sankey`; `recharts` SSR real.

## 4. checked / NOT checked / risks

**checked:** read-only previous; `git status` empty; `AGENTS.md`; `apps/web/AGENTS.md`; `package.json`; `apps/web/package.json`; `@/*`; no `cn`; no `--chart`; `globals.css`; `vitest.config.ts`; `project-results.test.tsx` jsdom; `@/*`; template `.opencode`; `opencode.json` secret not printed. `modern-web-guidance` search `responsive data visualization`. 

**not-done:** `world-map`, `sankey`, `d3`, `components.json`, `db:push --force`, `.mcp`, `mcp.servers`, `providers`, `ponytail`, secret rotation, `git rm`, `db` migrations, `HealthRing` replacement, backend wiring, commit, push, PR. 

**NOT checked:** tests/gates not yet run; `pnpm install`; `recharts` install/license; `SkillSpector`; `.git` history; `.env*`; `.mcp.json`; `npm` audit; Playwright; `@reviewer` reload; `mem.list_memories`; `.serena` gitignore; data shapes; `globals.css` vars; `trufflehog`; `gitleaks astextplain`. 

**risks:** **`opencode.json` `apiKey` rotation**; **no push**; `.git` hard-deny vs `install-hooks`; `.serena` tracked vs ignore; `mcp.servers` vs `mcp`; `recharts` dep; `npm` vs `npm.cmd`. 

## 5. после merge

**Что сломалось и как чинилось:**
- `pnpm` на PowerShell `.ps1` policy → **`pnpm.cmd`**; not execution policy change. 
- `pnpm test -- <file>` `vitest run --` запускает весь набор; targeted `pnpm.cmd exec vitest run <file>` для итерации; `pnpm.cmd test -- <file>` всё равно `vitest run --`, не filtering. 
- `charts.test` `width:25%`/`width:75%` vs React `width: 25%`/`width: 75%`; `width:2%` vs `width: 2%`. Test bug → assertion string; production output correct. 
- `ChartTooltipContent first possibly undefined` `noUncheckedIndexedAccess` → `if (!first) return null`. 
- `ChartContainer` + `ResponsiveContainer` в jsdom no size / non-Recharts child `x` not rendered; test wrong → assert `data-chart` + `--color-clicks` + `BarChart`. 
- `.serena/project.yml` CRLF warning; no content loss; `project_name` `template`→`seo-service`. `.serena` gitignore + tracked `.serena/project.yml` conflict; no `git rm`. 
- `ai-repo-safety` `gitleaks` `cannot spawn astextplain`, `unable to read files to diff`, `stderr is not empty`, missing `trufflehog`/`bandit`/`ruff`/`eslint`, internal `npm audit` `[WinError 2]`, `skipped lockfile audit`; **not full supply-chain**; `pnpm gate:gitleaks` separately green. 
- `gate --when commit` no staged → `0 commits`, `0 bytes`, vacuous. 
- `install-hooks` `.git/hooks/pre-commit` + `pre-push` managed block; no `--no-verify`. 
- `SkillSpector scan --no-llm` not available; `npx.cmd SkillSpector` E404 `not found`; not checked. 
- `npx.cmd skills list` no project skills (only `.opencode/skills` README + `.agents/skills` README); global not reloaded. 
- `pnpm audit` **NOT green**: `cross-spawn` critical `GHSA-ghv9-86vm-4v8m`, `esbuild` moderate `GHSA-67mh-4wv8-2f99`, `minimatch` moderate `GHSA-g3hv-75wg-m249`, `GHSA-c859-jr93-m5j4`; **not fixed** no `--force`, no scope. 

**checked:** `pnpm.cmd install`, `pnpm.cmd typecheck`, `pnpm.cmd gates`, `pnpm.cmd --filter @seo/web build`, `pnpm.cmd test`, `pnpm test -- apps/web/src/components/charts.test.tsx`, `pnpm.cmd exec vitest run apps/web/src/components/charts.test.tsx`, `test-designer`, `test-critic` self-review, `ponytail-review`, `modern-web-guidance`, `ai-repo-safety scan/gate/install-hooks`, `pnpm.cmd audit`, `git diff --check`, `git diff --stat`, `git status`. 

**not-done:** `world-map`, `sankey`, `d3`, `components.json`, `db:push --force`, `.mcp`, `mcp.servers`, `providers`, `ponytail`, secret rotation, `git rm`, DB migrations, `HealthRing` replacement, backend wiring, **commit**, **push**, PR, `@reviewer` reload + independent `@reviewer`, `/quest`, `/reload`, `mem.onboarding`, `mem.list_memories`, Playwright/Browse real chart, `SkillSpector`, `trufflehog`, `bandit`, `ruff`, `npm audit`, `gate --when push`, `gate --when tag`. 

**CodeBurn:** NOT checked.
