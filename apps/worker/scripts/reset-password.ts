import fs from "node:fs";
for (const line of fs.readFileSync("D:/template/.env", "utf8").split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
}

const { createRequire } = await import("node:module");
const require2 = createRequire("D:/template/apps/web/package.json");
const { hashPassword } = require2("better-auth/crypto");
const { eq } = require2("drizzle-orm");
const seoDb = require2("@seo/db");
const handle = seoDb.createDb(process.env.DATABASE_URL, {});
const db = handle.db;
const schema = seoDb.schema;

const email = process.env.NEW_ADMIN_EMAIL ?? "admin@seo.local";
const password = process.env.NEW_ADMIN_PASSWORD ?? "";
if (!password) throw new Error("NEW_ADMIN_PASSWORD not set");

const rows = await db.select().from(schema.users).where(eq(schema.users.email, email)).limit(1);
const user = rows[0];
if (!user) throw new Error("user not found: " + email);

const hash = await hashPassword(password);
const updated = await db
  .update(schema.authAccounts)
  .set({ password: hash })
  .where(eq(schema.authAccounts.userId, user.id))
  .returning({ id: schema.authAccounts.id });
console.log("password_reset accounts=" + updated.length + " user=" + user.id);
await handle.close();
