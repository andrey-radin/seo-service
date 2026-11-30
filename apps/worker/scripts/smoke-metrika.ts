import { metrikaDaily } from "@seo/integrations";
import { defaultDotEnvPaths, loadRuntimeDotEnv } from "@seo/shared";

loadRuntimeDotEnv(defaultDotEnvPaths());

const result = await metrikaDaily({
  token: process.env.METRIKA_OAUTH_TOKEN ?? "",
  counterId: process.env.METRIKA_COUNTER_ID ?? "",
  startDate: "2026-11-01",
  endDate: "2026-11-24",
});
console.log(JSON.stringify({ ok: result.ok, summary: result.summary, rows: (result.data as unknown[])?.length, first: (result.data as Array<{ date: string; sessions: number }>)?.[0] }));
