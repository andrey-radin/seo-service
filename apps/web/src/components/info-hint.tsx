"use client";

import { useEffect, useId, useRef, useState } from "react";

/**
 * Значок «?» в углу карточки: по клику открывает popover с человекочитаемой
 * справкой о том, что делает инструмент/сценарий. Никогда не открывает ссылку
 * карточки (прерывает событие щелчка). Закрывается по Esc и клику вне.
 */
export default function InfoHint({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  const [open, setOpen] = useState(false);
  const tooltipId = useId();
  const rootRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    function onPointerDown(event: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onPointerDown);
    };
  }, [open]);

  return (
    <span
      ref={rootRef}
      className="relative inline-flex"
      onClick={(event) => event.preventDefault()}
    >
      <button
        type="button"
        aria-label={`Справка: ${title}`}
        aria-expanded={open}
        aria-describedby={open ? tooltipId : undefined}
        onBlur={() => setOpen(false)}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setOpen((value) => !value);
        }}
        className={
          open
            ? "inline-flex h-6 w-6 items-center justify-center rounded-full bg-foreground text-xs font-semibold text-background hover:opacity-90"
            : "inline-flex h-6 w-6 items-center justify-center rounded-full border border-border bg-card text-xs font-semibold text-muted-foreground hover:border-success/30 hover:text-success"
        }
      >
        ?
      </button>
      {open && (
        <div
          id={tooltipId}
          role="tooltip"
          onClick={(event) => event.stopPropagation()}
          className="absolute right-0 top-8 z-20 w-72 rounded-lg border border-border bg-card p-3 shadow-lg"
        >
          <div className="text-sm font-semibold text-foreground">{title}</div>
          <div className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {description}
          </div>
        </div>
      )}
    </span>
  );
}
