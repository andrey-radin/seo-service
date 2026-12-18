import ThemeToggle from "./theme-toggle";

/** Хедер: тема, пользователь + выход. Навигация — в AppSidebar. */
export default async function AppHeader() {
  return (
    <header className="flex h-14 items-center justify-between gap-3 border-b border-border bg-card px-4 pl-16 md:px-6">
      <span className="min-w-0 truncate text-sm font-medium text-foreground">SEO-центр</span>
      <div className="ml-auto flex shrink-0 items-center gap-2 text-sm sm:gap-3">
        <ThemeToggle />
        <form action="/api/auth/sign-out" method="post">
          <button
            type="submit"
            className="h-9 rounded-md border border-border bg-card px-3.5 text-sm text-foreground hover:bg-muted"
          >
            Выйти
          </button>
        </form>
      </div>
    </header>
  );
}
