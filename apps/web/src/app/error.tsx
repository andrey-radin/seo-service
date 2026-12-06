"use client";

/** Граница ошибки (спека design-pass): вместо дефолтного Next-экрана. */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-zinc-50 px-6">
      <div className="w-full max-w-md rounded-xl border border-zinc-200 bg-white p-6 text-center">
        <h1 className="text-lg font-semibold text-zinc-900">Что-то пошло не так</h1>
        <p className="mt-2 text-sm text-zinc-600">
          Страница не смогла загрузиться. Попробуйте ещё раз — если ошибка повторяется,
          напишите в поддержку.
        </p>
        {error.digest && (
          <p className="mt-2 text-xs text-zinc-400">Код ошибки: {error.digest}</p>
        )}
        <button
          type="button"
          onClick={reset}
          className="mt-4 rounded-md bg-emerald-600 px-4 py-2 text-sm text-white hover:bg-emerald-500"
        >
          Повторить
        </button>
      </div>
    </div>
  );
}
