import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** liveness: процесс жив (без обращения к БД). */
export function GET() {
  return NextResponse.json(
    { status: "ok", ts: new Date().toISOString() },
    { status: 200 },
  );
}
