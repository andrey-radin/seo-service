import Link from "next/link";
import { Card } from "@/components/ui/card";

/** 404 в стиле приложения (спека design-pass). */
export default function NotFound() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-muted px-6">
      <Card className="w-full max-w-md rounded-lg border border-border bg-card p-6 text-center">
        <div className="text-4xl font-semibold text-zinc-300">404</div>
        <h1 className="mt-2 text-lg font-semibold text-foreground">Страница не найдена</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Возможно, она была удалена или ссылка устарела.
        </p>
        <Link
          href="/"
          className="mt-4 inline-block rounded-md bg-emerald-600 px-4 py-2 text-sm text-white hover:bg-emerald-500"
        >
          На главную
        </Link>
      </Card>
    </div>
  );
}
