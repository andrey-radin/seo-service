"use client";

import { useEffect, useState } from "react";
import { Moon, Sun } from "lucide-react";

/** Ключ сохранения темы; тот же ключ читает inline-скрипт в layout.tsx. */
export const THEME_STORAGE_KEY = "seo-theme";

type Theme = "light" | "dark";

function currentTheme(): Theme {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Приватный режим или запрет storage: тема живёт до перезагрузки.
  }
}

/**
 * Переключение светлой/тёмной темы. Начальное значение ставит inline-скрипт
 * в layout (system preference или сохранённый выбор), поэтому здесь нет
 * рассинхрона гидратации: до монтирования кнопка нейтральна.
 */
export default function ThemeToggle() {
  const [theme, setTheme] = useState<Theme | null>(null);

  useEffect(() => {
    setTheme(currentTheme());
  }, []);

  const next: Theme = theme === "light" ? "dark" : "light";
  const label = theme === null
    ? "Переключить тему"
    : next === "light" ? "Включить светлую тему" : "Включить тёмную тему";

  return (
    <button
      type="button"
      onClick={() => {
        const value = currentTheme() === "light" ? "dark" : "light";
        applyTheme(value);
        setTheme(value);
      }}
      aria-label={label}
      title={label}
      className="flex h-9 items-center gap-1.5 rounded-md border border-border bg-card px-3 text-foreground/80 hover:bg-muted"
    >
      {theme === "light" ? <Sun className="h-4 w-4" aria-hidden="true" /> : <Moon className="h-4 w-4" aria-hidden="true" />}
      <span className="hidden sm:inline">{theme === "light" ? "Светлая" : "Тёмная"}</span>
    </button>
  );
}
