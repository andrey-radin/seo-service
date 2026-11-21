import { NextResponse } from "next/server";
import { acceptanceKindSchema } from "@seo/shared";
import { listAcceptances, recordAcceptance, revokeAcceptance } from "@seo/db";
import { getDb } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * Согласия пользователя (§25). Запись — только за себя: согласие нельзя
 * «выдать» другому пользователю, поэтому userId берётся из сессии.
 */

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const accepted = await listAcceptances(getDb(), user.id);
  return NextResponse.json({ accepted });
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as { kind?: unknown } | null;
  const parsed = acceptanceKindSchema.safeParse(body?.kind);
  if (!parsed.success) {
    return NextResponse.json({ error: "неизвестный тип согласия" }, { status: 400 });
  }

  await recordAcceptance(getDb(), user.id, parsed.data);
  const accepted = await listAcceptances(getDb(), user.id);
  return NextResponse.json({ accepted }, { status: 201 });
}

export async function DELETE(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as { kind?: unknown } | null;
  const parsed = acceptanceKindSchema.safeParse(body?.kind);
  if (!parsed.success) {
    return NextResponse.json({ error: "неизвестный тип согласия" }, { status: 400 });
  }

  await revokeAcceptance(getDb(), user.id, parsed.data);
  const accepted = await listAcceptances(getDb(), user.id);
  return NextResponse.json({ accepted });
}
