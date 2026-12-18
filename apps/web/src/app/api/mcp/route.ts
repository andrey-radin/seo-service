import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { authenticateApiRequest } from "@/lib/api-auth";
import { buildMcpServer } from "@/lib/mcp/tools";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Спека mcp-server: read-only MCP endpoint (Streamable HTTP, stateless).
 * Auth — тот же Bearer api-ключ `seo_*`, что и REST v1 (scope read + rate-limit).
 * Write-инструментов нет: только чтение проектов/прогонов/находок/семантики/нейро.
 */
export async function POST(request: Request) {
  const auth = await authenticateApiRequest(request);
  if (!auth.ok) return auth.response;

  const server = buildMcpServer({
    userId: auth.actor.userId,
    workspaceId: auth.actor.workspaceId,
    role: auth.actor.role,
  });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless: сервер пересоздаётся на каждый POST
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request, {
      authInfo: {
        token: "api_key",
        clientId: auth.actor.keyId,
        scopes: auth.actor.scopes,
      },
    });
  } finally {
    await transport.close();
    await server.close();
  }
}

export function GET() {
  return Response.json(
    { error: "method_not_allowed", message: "MCP endpoint принимает только POST (JSON-RPC)." },
    { status: 405, headers: { Allow: "POST" } },
  );
}

export function DELETE() {
  return Response.json(
    { error: "method_not_allowed", message: "Stateless MCP: сессий нет, DELETE не нужен." },
    { status: 405, headers: { Allow: "POST" } },
  );
}
