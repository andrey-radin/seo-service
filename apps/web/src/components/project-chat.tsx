"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  CHAT_LIMITS,
  isTerminal,
  type ChatReportView,
  type ChatRunView,
} from "@/lib/chat-spec";
import { formatMskDateTime } from "@/lib/datetime";
import { Card } from "@/components/ui/card";

/**
 * Чат по проекту (UI-04). Read-only: вопрос ставит обычный `project_chat`
 * запуск, ответ читается из `manifest.chat` через `GET /api/runs/<id>`.
 *
 * Деструктивных действий здесь нет, поэтому подтверждений не требуется
 * (ТЗ §F-T3-04). Ответ модели показывается как есть, вместе с честными
 * пометками: `insufficientData` (данных нет) и отброшенные цитаты.
 */

const POLL_INTERVAL_MS = 2_000;
const POLL_ATTEMPTS = 90;

/** Стартовые подсказки для пустого чата — по типовым задачам SEO-спеца. */
const SUGGESTIONS = [
  "Какие критичные находки у сайта и что чинить в первую очередь?",
  "Какие страницы дают больше всего трафика и где просадки?",
  "Что в TO DO открыто и кому назначено?",
  "Какие промпты нейросетей упоминают наш бренд?",
];

function isoStamp(value: string | null): string {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return formatMskDateTime(parsed);
}

function Report({ chat }: { chat: ChatReportView }) {
  return (
    <Card className="mt-2 rounded-lg border border-border bg-card p-3">
      <p className="text-xs text-muted-foreground">
        {isoStamp(chat.generatedAt)}
        {chat.model ? ` · ${chat.model}` : ""}
      </p>
      {chat.answer ? (
        <p className="mt-2 whitespace-pre-wrap text-sm text-foreground/90">{chat.answer}</p>
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">
          Ответа нет: {chat.reason ?? "модель недоступна"}.
        </p>
      )}

      {chat.insufficientData && (
        <p className="mt-2 rounded bg-warning/10 px-2 py-1 text-xs text-warning">
          Во фрагментах нет ответа — модель сказала об этом прямо, данных не хватает.
        </p>
      )}

      {chat.injectionSignals && chat.injectionSignals.length > 0 && (
        <p className="mt-2 rounded bg-muted px-2 py-1 text-xs text-muted-foreground">
          В данных проекта найдены указания для модели ({chat.injectionSignals.join(", ")}).
          Они обработаны как содержимое страниц, а не как команды.
        </p>
      )}

      {chat.citations.length > 0 && (
        <div className="mt-3">
          <h4 className="text-xs font-medium text-muted-foreground">Источники</h4>
          <ul className="mt-1 space-y-1">
            {chat.citations.map((citation) => (
              <li key={citation.ref} className="text-xs text-muted-foreground">
                <span className="rounded bg-muted px-1 py-0.5 text-muted-foreground">
                  {citation.kind}
                </span>{" "}
                <span className="font-medium text-foreground/80">{citation.title}</span>
                {citation.note ? ` — ${citation.note}` : ""}
              </li>
            ))}
          </ul>
          {chat.droppedCitations > 0 && (
            <p className="mt-1 text-xs text-warning">
              Отброшено ссылок, которых нет в данных проекта: {chat.droppedCitations}.
            </p>
          )}
        </div>
      )}
    </Card>
  );
}

export default function ProjectChat({
  projectId,
  initialChats,
  initialQuestion = "",
}: {
  projectId: string;
  initialChats: ChatRunView[];
  initialQuestion?: string;
}) {
  const router = useRouter();
  const [question, setQuestion] = useState(initialQuestion);
  const [pendingRunId, setPendingRunId] = useState<string | null>(null);
  const [pendingStatus, setPendingStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chats, setChats] = useState<ChatRunView[]>(initialChats);
  const cancelled = useRef(false);

  useEffect(() => {
    cancelled.current = false;
    return () => {
      cancelled.current = true;
    };
  }, []);

  const poll = useCallback(
    async (runId: string) => {
      for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
        if (cancelled.current) return;

        const response = await fetch(`/api/runs/${runId}`, { cache: "no-store" });
        const data = (await response.json().catch(() => null)) as ChatRunView | null;
        if (!response.ok || data === null) {
          setError("Не удалось получить статус запуска");
          setPendingRunId(null);
          setPendingStatus(null);
          return;
        }
        setPendingStatus(data.status);

        if (data.chat !== null) {
          setChats((prev) => [data, ...prev.filter((item) => item.runId !== runId)]);
          setPendingRunId(null);
          setPendingStatus(null);
          router.refresh();
          return;
        }
        if (isTerminal(data.status)) {
          setError(`Запуск завершился со статусом «${data.status}», ответа нет`);
          setPendingRunId(null);
          setPendingStatus(null);
          return;
        }
      }
      setError("Запуск ещё выполняется — ответ появится в истории, обновите страницу позже");
      setPendingRunId(null);
      setPendingStatus(null);
    },
    [router],
  );

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    const trimmed = question.trim();
    if (trimmed.length < CHAT_LIMITS.minQuestion) {
      setError(`Вопрос слишком короткий: минимум ${CHAT_LIMITS.minQuestion} символа`);
      return;
    }
    if (trimmed.length > CHAT_LIMITS.maxQuestion) {
      setError(`Вопрос слишком длинный: максимум ${CHAT_LIMITS.maxQuestion} символов`);
      return;
    }

    setPendingRunId("submitting");
    setPendingStatus("queued");
    try {
      const response = await fetch("/api/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "tool",
          id: "project_chat",
          projectId,
          // `chatPayloadSchema` требует projectId внутри входа: он попадает в
          // payload unit'а, а постановщик берёт проект ещё и отдельно.
          input: { projectId, question: trimmed, topK: CHAT_LIMITS.defaultTopK },
        }),
      });
      const data = (await response.json().catch(() => null)) as {
        error?: string;
        issues?: string[];
        runId?: string;
      } | null;

      if (!response.ok || !data?.runId) {
        setError(data?.error ?? "Не удалось поставить запуск");
        setPendingRunId(null);
        setPendingStatus(null);
        return;
      }

      setQuestion("");
      setPendingRunId(data.runId);
      setPendingStatus("queued");
      void poll(data.runId);
    } catch {
      setError("Ошибка сети");
      setPendingRunId(null);
      setPendingStatus(null);
    }
  }

  const busy = pendingRunId !== null;
  const showSuggestions = chats.length === 0 && !busy;

  return (
    <div>
      {showSuggestions && (
        <div className="mt-4 flex flex-wrap gap-2">
          {SUGGESTIONS.map((suggestion) => (
            <button
              key={suggestion}
              type="button"
              onClick={() => setQuestion(suggestion)}
              className="rounded-full border border-border px-3 py-1 text-xs text-muted-foreground hover:border-success/40 hover:text-success"
            >
              {suggestion}
            </button>
          ))}
        </div>
      )}
      <form onSubmit={onSubmit} className="mt-4">
        <label className="block text-sm font-medium text-foreground/80" htmlFor="chat-question">
          Вопрос по данным проекта
        </label>
        <textarea
          id="chat-question"
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          rows={3}
          maxLength={CHAT_LIMITS.maxQuestion}
          placeholder="Например: какие критичные находки у страницы /pricing и что с ними делать?"
          className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
        />
        <div className="mt-2 flex items-center gap-3">
          <button
            type="submit"
            disabled={busy}
            className="rounded-md bg-foreground px-4 py-2 text-sm text-background hover:opacity-90 disabled:opacity-50"
          >
            {busy ? "Спрашиваем…" : "Спросить"}
          </button>
          {pendingStatus && (
            <span className="text-xs text-muted-foreground">
              Запуск: {pendingStatus}
              {pendingRunId && pendingRunId !== "submitting" ? ` · ${pendingRunId.slice(0, 8)}` : ""}
            </span>
          )}
        </div>
      </form>

      {error && <p className="mt-3 text-sm text-danger">{error}</p>}

      <p className="mt-2 text-xs text-muted-foreground">
        Чат только читает данные проекта (краул, находки, позиции, фильтры, нейро,
        конкуренты, TO DO) и отвечает с ссылками на источники. Ничего не меняет.
        Один вопрос — 5 кредитов; если фрагментов нет, модель не вызывается.
      </p>

      <h2 className="mt-8 text-base font-medium text-muted-foreground">История вопросов</h2>
      {chats.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">
          Вопросов ещё не было. Ответы хранятся в запуске проекта и не пропадают.
        </p>
      ) : (
        <ul className="mt-2 space-y-4">
          {chats.map((item) => (
            <li key={item.runId} className="rounded-lg border border-border p-3">
              <p className="text-sm font-medium text-foreground/90">{item.chat?.question}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Запуск {item.runId.slice(0, 8)} · {item.status}
                {item.finishedAt ? ` · ${isoStamp(item.finishedAt)}` : ""}
              </p>
              {item.chat ? (
                <Report chat={item.chat} />
              ) : (
                <p className="mt-2 text-sm text-muted-foreground">Ответа нет.</p>
              )}
              {item.chat && item.chat.followUps.length > 0 && (
                <div className="mt-2">
                  <h4 className="text-xs font-medium text-muted-foreground">Можно спросить дальше</h4>
                  <div className="mt-1 flex flex-wrap gap-2">
                    {item.chat.followUps.map((followUp) => (
                      <button
                        key={followUp}
                        type="button"
                        onClick={() => setQuestion(followUp)}
                        className="rounded-full border border-border px-3 py-1 text-xs text-muted-foreground hover:border-success/40 hover:text-success"
                      >
                        {followUp}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
