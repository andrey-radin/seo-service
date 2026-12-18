import { fetchPage, type FetchPolicyOptions } from "@seo/crawler";
import { JobError } from "@seo/shared";
import { createRenderTransport, type RenderTransport } from "./render-transport";

/**
 * Общий загрузчик страниц для browser-lane: рендер-транспорт отдаёт HTML
 * после выполнения скриптов, а SSRF-проверка, редиректы и декодирование
 * остаются в `@seo/crawler`.
 */

export type RenderTransportFactory = () => Promise<RenderTransport>;
export type ResolveHost = NonNullable<FetchPolicyOptions["resolveHost"]>;

export function renderPageLoader(
  transport: RenderTransport,
  resolveHost?: ResolveHost,
): typeof fetchPage {
  return (url, options = {}) =>
    fetchPage(url, {
      ...options,
      transport,
      ...(resolveHost ? { resolveHost } : {}),
    });
}

export interface PageLoaderHandle {
  loader: typeof fetchPage;
  close: () => Promise<void>;
}

export interface OpenPageLoaderInput {
  kind: string;
  lane: "service" | "browser";
  renderJs: unknown;
  fetchPageImpl?: typeof fetchPage;
  renderTransportFactory?: RenderTransportFactory;
  resolveHost?: ResolveHost;
}

/** Валидирует пару lane/renderJs и открывает транспорт только в browser-lane. */
export async function openPageLoader(input: OpenPageLoaderInput): Promise<PageLoaderHandle> {
  const wantsRender = input.renderJs === true;
  if (input.lane === "browser") {
    if (!wantsRender) {
      throw new JobError(
        "engine_unavailable",
        `${input.kind}: browser-lane доступен только с renderJs=true`,
      );
    }
    const transport = await (input.renderTransportFactory ?? createRenderTransport)();
    return {
      loader: input.fetchPageImpl ?? renderPageLoader(transport, input.resolveHost),
      close: async () => {
        await transport.close().catch(() => undefined);
      },
    };
  }
  if (wantsRender) {
    throw new JobError(
      "validation",
      `${input.kind}: renderJs=true требует browser-lane; проверьте laneContext`,
    );
  }
  return {
    loader: input.fetchPageImpl ?? fetchPage,
    close: async () => undefined,
  };
}
