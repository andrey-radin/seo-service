# CLAUDE.md

Read `AGENTS.md` first — it is the canonical agent/process guide for this repo
(pipeline, conventions, gates, forbidden actions). `docs/CONVENTIONS.md` has
the code-style rules; `docs/architecture.md` maps the packages.

Quick reference:

- Install: `pnpm install` (pnpm 12, Node >=22.12)
- Dev: `pnpm web:dev` + `pnpm worker:dev` (PostgreSQL 18 + pgvector required)
- Verify: `pnpm gates` must be green; UI changes also need `pnpm test:e2e`
- Tests-first for non-trivial logic; one commit = one logical unit
- Never commit `.env`, keys, or generated files; `.env.example` stays secret-free
