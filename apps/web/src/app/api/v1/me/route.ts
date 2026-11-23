import { NextResponse } from "next/server";
import { authenticateApiRequest } from "@/lib/api-auth";

export const dynamic = "force-dynamic";

/** §26 (F6): проверка ключа и его прав без доступа к доменным данным. */
export async function GET(request: Request) {
  const auth = await authenticateApiRequest(request);
  if (!auth.ok) return auth.response;

  return NextResponse.json(
    {
      data: {
        key: {
          id: auth.actor.keyId,
          name: auth.actor.keyName,
          prefix: auth.actor.prefix,
        },
        workspaceId: auth.actor.workspaceId,
        userId: auth.actor.userId,
        role: auth.actor.role,
        scopes: auth.actor.scopes,
        rateLimitPerMinute: auth.actor.rateLimit,
      },
    },
    { headers: auth.headers },
  );
}
