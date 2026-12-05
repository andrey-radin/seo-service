# PR

## What / why

## Checklist

- [ ] minimal diff; no scope creep
- [ ] tests-first; test-designer→test-critic; `pnpm test`
- [ ] `pnpm gates` green
- [ ] `pnpm --filter @seo/web build`
- [ ] `ai-repo-safety scan`; `gate --when commit`; `gate --when push`; no `--no-verify`
- [ ] no secrets; no `.env*`; no `.mcp.json`; no `.git`; no `db:push --force`
- [ ] no push/PR unless requested
- [ ] `checked` / `NOT checked`
