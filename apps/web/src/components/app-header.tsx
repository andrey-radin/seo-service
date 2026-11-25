/** Хедер: пользователь + выход. Навигация — в AppSidebar. */
export default async function AppHeader() {
  return (
    <header className="flex items-center justify-end border-b border-zinc-200 bg-white px-6 py-3">
      <div className="flex items-center gap-4 text-sm">
        <span className="text-zinc-600">SEO-центр «SEO-center»</span>
        <form action="/api/auth/sign-out" method="post">
          <button
            type="submit"
            className="rounded-md border border-zinc-300 px-3 py-1 text-zinc-700 hover:bg-zinc-50"
          >
            Выйти
          </button>
        </form>
      </div>
    </header>
  );
}
