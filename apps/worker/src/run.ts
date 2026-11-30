import { defaultDotEnvPaths, loadRuntimeDotEnv } from "@seo/shared";
import { main } from "./main";

loadRuntimeDotEnv(defaultDotEnvPaths());
main().catch((error: unknown) => {
  process.stderr.write(
    `${JSON.stringify({
      ts: new Date().toISOString(),
      level: "error",
      logger: "worker",
      msg: "worker crashed",
      error: error instanceof Error ? error.message : String(error),
    })}\n`,
  );
  process.exitCode = 1;
});
