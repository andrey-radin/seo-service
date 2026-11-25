"use client";

import { useState } from "react";

/**
 * Значок «?» в углу карточки: по клику открывает popover с человекочитаемой
 * справкой о том, что делает инструмент/сценарий. Никогда не открывает ссылку
 * карточки (прерывает событие щелчка).
 */
export default function InfoHint({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  const [open, setOpen] = useState(false);

  return (
    <span
      className="relative inline-flex"
      onClick={(event) => event.preventDefault()}
    >
      <button
        type="button"
        aria-label={`Справка: ${title}`}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setOpen((value) => !value);
        }}
        className={
          open
            ? "inline-flex h-6 w-6 items-center justify-center rounded-full bg-emerald-600 text-xs font-semibold text-white hover:bg-emerald-500"
            : "inline-flex h-6 w-6 items-center justify-center rounded-full border border-zinc-300 bg-white text-xs font-semibold text-zinc-500 hover:border-emerald-300 hover:text-emerald-700"
        }
      >
        ?
      </button>
      {open && (
        <div
          role="tooltip"
          onClick={(event) => event.stopPropagation()}
          className="absolute right-0 top-8 z-20 w-72 rounded-lg border border-zinc-200 bg-white p-3 shadow-lg"
        >
          <div className="text-sm font-semibold text-zinc-900">{title}</div>
          <div className="mt-1 text-xs leading-relaxed text-zinc-600">
            {description}
          </div>
        </div>
      )}
    </span>
  );
}
