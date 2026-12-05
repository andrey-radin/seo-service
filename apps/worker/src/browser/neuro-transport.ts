import {
  createPlaywrightTransport,
  createTwoCaptchaSolver,
  parseProxyUrl,
  type NeuroTransport,
  type PlaywrightProxy,
} from "@seo/neuro";
import type { Env } from "@seo/shared";

/**
 * docs/specs/neuro-sessions.md: сборка neuro-транспорта из env.
 *
 * - `NEURO_BROWSER_PROXY` — опциональный прокси (http/socks5);
 *   невалидный URL → транспорт без прокси + причина в `note`, а не падение.
 * - `TWOCAPTCHA_API_KEY` — включает fallback-солвер SmartCaptcha.
 * - `NEURO_WARMUP` — авто-прогрев профиля (default true).
 */

export interface NeuroTransportEnvNotes {
  proxy: PlaywrightProxy | null;
  proxyRejected: string | null;
  captchaSolverEnabled: boolean;
}

export function neuroTransportFromEnv(
  env: Pick<Env, "NEURO_BROWSER_PROXY" | "TWOCAPTCHA_API_KEY" | "NEURO_WARMUP">,
): { transport: NeuroTransport; notes: NeuroTransportEnvNotes } {
  const { proxy, reason } = parseProxyUrl(env.NEURO_BROWSER_PROXY);
  const captchaSolver = env.TWOCAPTCHA_API_KEY
    ? createTwoCaptchaSolver(env.TWOCAPTCHA_API_KEY)
    : null;
  const transport = createPlaywrightTransport({
    proxy,
    captchaSolver,
    warmup: env.NEURO_WARMUP,
  });
  return {
    transport,
    notes: {
      proxy,
      proxyRejected: reason,
      captchaSolverEnabled: captchaSolver !== null,
    },
  };
}
