"use client";

import { Card } from "@/components/ui/card";

/** Граница ошибки (спека design-pass): вместо дефолтного Next-экрана. */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-muted px-6">
      <Card className="w-full max-w-md rounded-lg border border-border bg-card p-6 text-center">
        <h1 className="text-lg font-semibold text-foreground">Что-то пошло не так</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Страница не смогла загрузиться. Попробуйте ещё раз — если ошибка повторяется,
          напишите в поддержку.
        </p>
        {error.digest && (
          <p className="mt-2 text-xs text-muted-foreground">Код ошибки: {error.digest}</p>
        )}
        <button
          type="button"
          onClick={reset}
          className="mt-4 rounded-md bg-emerald-600 px-4 py-2 text-sm text-white hover:bg-emerald-500"
        >
          Повторить
        </button>
      </Card>
    </div>
  );
}
