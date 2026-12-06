import { expect, test as setup } from "@playwright/test";

const EMAIL = "qa-audit@test.local";
const PASSWORD = "Qa-Audit-2026!";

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
  console.log("sign-in status:", res.status(), await res.text());
  expect(res.ok(), "QA-логин должен отвечать 200").toBeTruthy();
  await request.storageState({ path: "e2e/.auth/user.json" });
});
