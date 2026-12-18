// QA-пользователь для e2e (pnpm test:e2e). Идемпотентно: при повторном
// запуске обновляет пароль существующей учётки. Не для прода.
// Запуск: pnpm qa:user   (email/пароль — env E2E_QA_EMAIL / E2E_QA_PASSWORD)
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { hashPassword } from "better-auth/crypto";

const EMAIL = process.env.E2E_QA_EMAIL ?? "qa-audit@test.local";
const PASSWORD = process.env.E2E_QA_PASSWORD ?? "Qa-Audit-2026!";

const env = Object.fromEntries(
  readFileSync(new URL("../../.env", import.meta.url), "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
    }),
);

const client = new pg.Client({ connectionString: env.DATABASE_URL });
await client.connect();
const passwordHash = await hashPassword(PASSWORD);

try {
  await client.query("BEGIN");
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM workspaces ORDER BY created_at LIMIT 1",
  );
  if (!rows[0]) throw new Error("В БД нет ни одного workspace — сначала pnpm db:migrate и первый вход");
  const workspaceId = rows[0].id;
  await client.query("SELECT set_config('app.workspace_id', $1, true)", [workspaceId]);

  const existing = await client.query<{ id: string }>(
    "SELECT id FROM users WHERE lower(email) = lower($1)",
    [EMAIL],
  );

  let userId: string;
  if (existing.rows[0]) {
    userId = existing.rows[0].id;
    const upd = await client.query(
      "UPDATE auth_accounts SET password = $1 WHERE user_id = $2 AND provider_id = 'credential'",
      [passwordHash, userId],
    );
    if (upd.rowCount === 0) {
      await client.query(
        `INSERT INTO auth_accounts (id, user_id, account_id, provider_id, password)
         VALUES ($1, $2, $3, 'credential', $4)`,
        [randomUUID(), userId, userId, passwordHash],
      );
    }
    console.log("updated", EMAIL);
  } else {
    userId = randomUUID();
    await client.query(
      `INSERT INTO users (id, workspace_id, email, name, role, email_verified)
       VALUES ($1, $2, $3, 'QA Audit', 'admin', true)`,
      [userId, workspaceId, EMAIL],
    );
    await client.query(
      `INSERT INTO auth_accounts (id, user_id, account_id, provider_id, password)
       VALUES ($1, $2, $3, 'credential', $4)`,
      [randomUUID(), userId, userId, passwordHash],
    );
    console.log("created", EMAIL);
  }
  await client.query("COMMIT");
} catch (e) {
  await client.query("ROLLBACK");
  throw e;
} finally {
  await client.end();
}
