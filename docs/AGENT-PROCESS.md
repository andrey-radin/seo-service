# AGENT-PROCESS

`plan -> approve -> implement (min diff + tests) -> verify (green) -> review -> security -> done`.

1. `docs/specs/<task>.md`.
2. tests-first `test-designer` -> `test-critic`.
3. `pnpm test -- <file>` red->green.
4. `pnpm install`; `pnpm typecheck`; `pnpm lint`; `pnpm test`; `pnpm --filter @seo/web typecheck`; `pnpm --filter @seo/web build`; `pnpm gates`.
5. read-only `@reviewer` + `ponytail-review`.
6. `py -3 -m ai_repo_safety scan --target .`; `gate --when commit`; `gate --when push`; `install-hooks`; `SkillSpector scan --no-llm` if skills changed.
7. `git diff`; no extra; no commit/push unless requested.
8. `modern-web-guidance` first for HTML/CSS/client JS; Playwright/Browse.
9. `docs/CONVENTIONS.md`.
