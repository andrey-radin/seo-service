import { NextResponse } from "next/server";
import { hasAnyUser, bootstrapAdmin, BootstrapError } from "@seo/db";
import { getDb, withSystem } from "@/lib/db";
import { serverEnv } from "@/lib/server-env";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

/** First-run bootstrap (§25): создать admin один раз, регистрация закрыта. */

async function GETImpl() {
  const hasUser = await withSystem(() => hasAnyUser(getDb()));
  return NextResponse.json({ needed: !hasUser, setupConfigured: Boolean(serverEnv().SETUP_CODE) });
}

async function POSTImpl(request: Request) {
  if (await withSystem(() => hasAnyUser(getDb()))) {
    return NextResponse.json({ error: "Bootstrap уже выполнен, регистрация закрыта" }, { status: 409 });
  }

  const body = (await request.json().catch(() => null)) as {
    email?: string;
    name?: string;
    password?: string;
    workspaceName?: string;
    setupCode?: string;
  } | null;

  if (!body?.email || !body?.password) {
    return NextResponse.json({ error: "email и password обязательны" }, { status: 400 });
  }

  const expected = serverEnv().SETUP_CODE;
  if (!expected) {
    return NextResponse.json({ error: "SETUP_CODE не настроен на сервере" }, { status: 500 });
  }

  const email = body.email;
  const password = body.password;
  try {
    const result = await withSystem(() => bootstrapAdmin(getDb(), {
      email,
      name: body.name ?? email.split("@")[0] ?? "Admin",
      password,
      workspaceName: body.workspaceName,
      setupCode: body.setupCode ?? "",
      expectedSetupCode: expected,
    }));
    return NextResponse.json({ ok: true, userId: result.userId }, { status: 201 });
  } catch (error) {
    if (error instanceof BootstrapError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }
}

export const GET = withUiApiError("GET /api/setup", GETImpl);
export const POST = withUiApiError("POST /api/setup", POSTImpl);
