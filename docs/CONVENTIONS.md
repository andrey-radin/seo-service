# CONVENTIONS

- Language: ru. No AI slop. Short, factual, verifiable.
- Minimal complete change. No unrequested refactor/feature/option/dep. Match style. Keep validation/error handling. Don't break callers.
- tests-first; never edit test to match wrong code; no self-comparison; no fabricated. New non-trivial logic >=1 test. test-designer→test-critic. `pnpm test -- <file>` red->green. `pnpm gates`.
- Done = build+test+lint+typecheck green. Say what not checked. No claim ran/checked if not.
- No secrets printed; `.env*` read+write allowed; `.env` never committed; `.env.example` no secrets; `.mcp.json`, keys, `.git`.
- No commit/push/deploy/pay/send without explicit request. `--no-verify` not used. Hard-to-undo ask.
- No `.git`, `node_modules`, lockfile, DB migration, CI, generated, API contract, `shortcut:` changes without confirmation. `AGENTS.md`/`.opencode`/`.agents`/`.serena`/`.github` merge not overwrite.
- `shortcut: <limit>, <when to upgrade>`.
