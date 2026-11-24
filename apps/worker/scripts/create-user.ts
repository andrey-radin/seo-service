import fs from "node:fs";
for (const line of fs.readFileSync("D:/template/.env", "utf8").split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
}


const email = process.env.NEW_ADMIN_EMAIL ?? "admin@seo.local";
const password = process.env.NEW_ADMIN_PASSWORD ?? "";
if (!password) throw new Error("NEW_ADMIN_PASSWORD not set");

const { getAuth } = await import("../../web/src/lib/auth.ts");
const auth = getAuth();
const res = await auth.api.signUpEmail({
  body: { email, password, name: "Admin" },
});
console.log("signup ok user=" + res.user?.id);
