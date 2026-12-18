import { expect, test as setup } from "@playwright/test";

// Учётка создаётся `pnpm qa:user` (packages/db/qa-user.mts); email/пароль
// можно переопределить env E2E_QA_EMAIL / E2E_QA_PASSWORD.
const EMAIL = process.env.E2E_QA_EMAIL ?? "qa-audit@test.local";
const PASSWORD = process.env.E2E_QA_PASSWORD ?? "Qa-Audit-2026!";

/**
 * Один логин на весь прогон: better-auth ставит cookie сессии,
 * storageState раздаётся всем проектам. Без этого каждый тест
 * делал бы POST /api/auth/sign-in/email и ловил rate-limit/таймауты.
 */
setup("authenticate", async ({ request }) => {
  const res = await request.post("/api/auth/sign-in/email", {
    headers: { Origin: "http://localhost:3000" },
    data: { email: EMAIL, password: PASSWORD },
  });
  expect(res.status(), "QA-логин должен отвечать 200").toBe(200);
  await request.storageState({ path: "e2e/.auth/user.json" });
});
