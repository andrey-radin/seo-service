import ThemeToggle from "./theme-toggle";

/** Хедер: тема, пользователь + выход. Навигация — в AppSidebar. */
export default async function AppHeader() {
  return (
    <header className="flex items-center justify-end border-b border-border bg-card px-6 py-3">
      <div className="flex items-center gap-4 text-sm">
        <span className="text-muted-foreground">SEO-центр «SEO-center»</span>
        <ThemeToggle />
        <form action="/api/auth/sign-out" method="post">
          <button
            type="submit"
            className="rounded-lg border border-border px-3 py-1 text-foreground/80 hover:bg-muted"
          >
            Выйти
          </button>
        </form>
      </div>
    </header>
  );
}
