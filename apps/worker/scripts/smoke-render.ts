import { createRenderTransport } from "../src/browser/render-transport";

const transport = await createRenderTransport({ settleMs: 500 });
try {
  const response = await transport("https://example.com/", {
    headers: { "user-agent": "SeoCenterBot/1.0" },
    timeoutMs: 20_000,
    maxBytes: 2 * 1024 * 1024,
  });
  const html = response.body.toString("utf8");
  console.log(
    JSON.stringify({
      status: response.status,
      bytes: response.bytes ?? response.body.length,
      ttfbMs: response.ttfbMs,
      rendered: response.headers["x-seocenter-rendered"],
      hasHtml: html.includes("<html"),
      title: /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? null,
    }),
  );
} finally {
  await transport.close();
}
