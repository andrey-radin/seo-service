"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/utils";

export type ToastTone = "success" | "error" | "info";

interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
}

export interface ConfirmOptions {
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "default" | "danger";
}

export interface PromptOptions {
  title: string;
  description?: string;
  placeholder?: string;
  confirmLabel?: string;
  required?: boolean;
}

type Dialog =
  | { kind: "confirm"; options: ConfirmOptions; resolve: (value: boolean) => void }
  | { kind: "prompt"; options: PromptOptions; resolve: (value: string | null) => void };

interface FeedbackApi {
  toast: (message: string, tone?: ToastTone) => void;
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  prompt: (options: PromptOptions) => Promise<string | null>;
}

const FeedbackContext = createContext<FeedbackApi | null>(null);

export function useFeedback(): FeedbackApi {
  const value = useContext(FeedbackContext);
  if (!value) throw new Error("useFeedback должен вызываться внутри FeedbackProvider");
  return value;
}

const TOAST_TONES: Record<ToastTone, string> = {
  success: "border-success/30 bg-success/10 text-success",
  error: "border-danger/30 bg-danger/10 text-danger",
  info: "border-border bg-card text-foreground/90",
};

const TOAST_TIMEOUT_MS = 5000;

/**
 * Общая обратная связь интерфейса: тосты и модальные подтверждения вместо
 * window.confirm/prompt. Провайдер один на приложение (корневой layout).
 */
export function FeedbackProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const counter = useRef(0);

  const toast = useCallback((message: string, tone: ToastTone = "info") => {
    counter.current += 1;
    const id = counter.current;
    setToasts((current) => [...current.slice(-3), { id, message, tone }]);
    window.setTimeout(() => {
      setToasts((current) => current.filter((item) => item.id !== id));
    }, TOAST_TIMEOUT_MS);
  }, []);

  const confirm = useCallback(
    (options: ConfirmOptions) =>
      new Promise<boolean>((resolve) => setDialog({ kind: "confirm", options, resolve })),
    [],
  );

  const prompt = useCallback(
    (options: PromptOptions) =>
      new Promise<string | null>((resolve) => setDialog({ kind: "prompt", options, resolve })),
    [],
  );

  const api = useMemo(() => ({ toast, confirm, prompt }), [toast, confirm, prompt]);

  return (
    <FeedbackContext.Provider value={api}>
      {children}

      <div
        aria-live="polite"
        className="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2"
      >
        {toasts.map((item) => (
          <div
            key={item.id}
            role={item.tone === "error" ? "alert" : "status"}
            className={cn(
              "pointer-events-auto flex items-start justify-between gap-3 rounded-lg border px-3 py-2 text-sm shadow-lg",
              TOAST_TONES[item.tone],
            )}
          >
            <span className="min-w-0 break-words">{item.message}</span>
            <button
              type="button"
              aria-label="Закрыть"
              onClick={() => setToasts((current) => current.filter((entry) => entry.id !== item.id))}
              className="shrink-0 rounded p-0.5 text-xs opacity-70 hover:opacity-100"
            >
              ✕
            </button>
          </div>
        ))}
      </div>

      {dialog?.kind === "confirm" && (
        <ConfirmDialog
          options={dialog.options}
          onResolve={(value) => {
            dialog.resolve(value);
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === "prompt" && (
        <PromptDialog
          options={dialog.options}
          onResolve={(value) => {
            dialog.resolve(value);
            setDialog(null);
          }}
        />
      )}
    </FeedbackContext.Provider>
  );
}

function DialogFrame({
  title,
  description,
  children,
  onCancel,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
  onCancel: () => void;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="feedback-dialog-title"
        className="w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-xl"
      >
        <h2 id="feedback-dialog-title" className="text-base font-semibold text-foreground">
          {title}
        </h2>
        {description && <p className="mt-2 text-sm text-muted-foreground">{description}</p>}
        {children}
      </div>
    </div>
  );
}

function ConfirmDialog({
  options,
  onResolve,
}: {
  options: ConfirmOptions;
  onResolve: (value: boolean) => void;
}) {
  return (
    <DialogFrame title={options.title} description={options.description} onCancel={() => onResolve(false)}>
      <div className="mt-5 flex justify-end gap-2">
        <button
          type="button"
          onClick={() => onResolve(false)}
          className="rounded-md border border-border px-3 py-1.5 text-sm text-foreground/80 hover:bg-muted"
        >
          {options.cancelLabel ?? "Отмена"}
        </button>
        <button
          type="button"
          autoFocus
          onClick={() => onResolve(true)}
          className={cn(
            "rounded-md px-3 py-1.5 text-sm text-white",
            options.tone === "danger" ? "bg-red-600 hover:bg-danger" : "bg-emerald-600 hover:bg-emerald-500",
          )}
        >
          {options.confirmLabel ?? "Подтвердить"}
        </button>
      </div>
    </DialogFrame>
  );
}

function PromptDialog({
  options,
  onResolve,
}: {
  options: PromptOptions;
  onResolve: (value: string | null) => void;
}) {
  const [value, setValue] = useState("");
  const empty = options.required !== false && value.trim().length === 0;

  return (
    <DialogFrame title={options.title} description={options.description} onCancel={() => onResolve(null)}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!empty) onResolve(value.trim());
        }}
      >
        <input
          autoFocus
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder={options.placeholder}
          className="mt-4 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
        />
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => onResolve(null)}
            className="rounded-md border border-border px-3 py-1.5 text-sm text-foreground/80 hover:bg-muted"
          >
            Отмена
          </button>
          <button
            type="submit"
            disabled={empty}
            className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            {options.confirmLabel ?? "Подтвердить"}
          </button>
        </div>
      </form>
    </DialogFrame>
  );
}
