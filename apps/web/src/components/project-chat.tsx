"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  CHAT_LIMITS,
  isTerminal,
  type ChatReportView,
  type ChatRunView,
} from "@/lib/chat-spec";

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

function isoStamp(value: string | null): string {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toISOString().slice(0, 16).replace("T", " ");
}

function Report({ chat }: { chat: ChatReportView }) {
  return (
    <div className="mt-2 rounded-md border border-zinc-200 bg-white p-3">
      <p className="text-xs text-zinc-400">
        {isoStamp(chat.generatedAt)}
        {chat.model ? ` · ${chat.model}` : ""}
      </p>
      {chat.answer ? (
        <p className="mt-2 whitespace-pre-wrap text-sm text-zinc-800">{chat.answer}</p>
      ) : (
        <p className="mt-2 text-sm text-zinc-500">
          Ответа нет: {chat.reason ?? "модель недоступна"}.
        </p>
      )}

      {chat.insufficientData && (
        <p className="mt-2 rounded bg-amber-50 px-2 py-1 text-xs text-amber-800">
          Во фрагментах нет ответа — модель сказала об этом прямо, данных не хватает.
        </p>
      )}

      {chat.injectionSignals && chat.injectionSignals.length > 0 && (
        <p className="mt-2 rounded bg-zinc-100 px-2 py-1 text-xs text-zinc-600">
          В данных проекта найдены указания для модели ({chat.injectionSignals.join(", ")}).
          Они обработаны как содержимое страниц, а не как команды.
        </p>
      )}

      {chat.citations.length > 0 && (
        <div className="mt-3">
          <h4 className="text-xs font-medium text-zinc-500">Источники</h4>
          <ul className="mt-1 space-y-1">
            {chat.citations.map((citation) => (
              <li key={citation.ref} className="text-xs text-zinc-600">
                <span className="rounded bg-zinc-100 px-1 py-0.5 text-zinc-500">
                  {citation.kind}
                </span>{" "}
                <span className="font-medium text-zinc-700">{citation.title}</span>
                {citation.note ? ` — ${citation.note}` : ""}
              </li>
            ))}
          </ul>
          {chat.droppedCitations > 0 && (
            <p className="mt-1 text-xs text-amber-700">
              Отброшено ссылок, которых нет в данных проекта: {chat.droppedCitations}.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export default function ProjectChat({
  projectId,
  initialChats,
}: {
  projectId: string;
  initialChats: ChatRunView[];
}) {
  const router = useRouter();
  const [question, setQuestion] = useState("");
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
        missingAcceptances?: string[];
        runId?: string;
      } | null;

      if (!response.ok || !data?.runId) {
        const missing = data?.missingAcceptances ?? [];
        setError(
          missing.length > 0
            ? `${data?.error ?? "Требуется принятие рисков"}: ${missing.join(", ")} — примите их в «Настройках».`
            : (data?.error ?? "Не удалось поставить запуск"),
        );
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

  return (
    <div>
      <form onSubmit={onSubmit} className="mt-4">
        <label className="block text-sm font-medium text-zinc-700" htmlFor="chat-question">
          Вопрос по данным проекта
        </label>
        <textarea
          id="chat-question"
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          rows={3}
          maxLength={CHAT_LIMITS.maxQuestion}
          placeholder="Например: какие критичные находки у страницы /pricing и что с ними делать?"
          className="mt-1 w-full rounded-md border border-zinc-300 px-3 py-2 text-sm"
        />
        <div className="mt-2 flex items-center gap-3">
          <button
            type="submit"
            disabled={busy}
            className="rounded-md bg-emerald-600 px-4 py-2 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            {busy ? "Спрашиваем…" : "Спросить"}
          </button>
          {pendingStatus && (
            <span className="text-xs text-zinc-500">
              Запуск: {pendingStatus}
              {pendingRunId && pendingRunId !== "submitting" ? ` · ${pendingRunId.slice(0, 8)}` : ""}
            </span>
          )}
        </div>
      </form>

      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

      <p className="mt-2 text-xs text-zinc-500">
        Чат только читает данные проекта (краул, находки, позиции, фильтры, нейро,
        конкуренты, TO DO) и отвечает с ссылками на источники. Ничего не меняет.
        Один вопрос — 5 кредитов; если фрагментов нет, модель не вызывается.
      </p>

      <h2 className="mt-8 text-base font-medium text-zinc-500">История вопросов</h2>
      {chats.length === 0 ? (
        <p className="mt-2 text-sm text-zinc-500">
          Вопросов ещё не было. Ответы хранятся в запуске проекта и не пропадают.
        </p>
      ) : (
        <ul className="mt-2 space-y-4">
          {chats.map((item) => (
            <li key={item.runId} className="rounded-lg border border-zinc-200 p-3">
              <p className="text-sm font-medium text-zinc-800">{item.chat?.question}</p>
              <p className="mt-1 text-xs text-zinc-400">
                Запуск {item.runId.slice(0, 8)} · {item.status}
                {item.finishedAt ? ` · ${isoStamp(item.finishedAt)}` : ""}
              </p>
              {item.chat ? (
                <Report chat={item.chat} />
              ) : (
                <p className="mt-2 text-sm text-zinc-500">Ответа нет.</p>
              )}
              {item.chat && item.chat.followUps.length > 0 && (
                <div className="mt-2">
                  <h4 className="text-xs font-medium text-zinc-500">Можно спросить дальше</h4>
                  <div className="mt-1 flex flex-wrap gap-2">
                    {item.chat.followUps.map((followUp) => (
                      <button
                        key={followUp}
                        type="button"
                        onClick={() => setQuestion(followUp)}
                        className="rounded-full border border-zinc-300 px-3 py-1 text-xs text-zinc-600 hover:border-emerald-400 hover:text-emerald-700"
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
