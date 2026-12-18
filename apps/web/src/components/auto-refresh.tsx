"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

const SSE_OPEN_TIMEOUT_MS = 10_000;

/**
 * Автообновление RSC-страницы, пока на ней есть активные запуски.
 * Основной канал — SSE /api/runs/stream: сервер шлёт событие при смене
 * прогресса, мы делаем router.refresh(). Если SSE не открылся за 10 с
 * (старый браузер, прокси без buffering-off), откатываемся на interval.
 */
export default function AutoRefresh({
  active,
  intervalMs = 5000,
}: {
  active: boolean;
  intervalMs?: number;
}) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;

    let fallback: ReturnType<typeof setInterval> | undefined;
    const startFallback = () => {
      if (fallback === undefined) {
        fallback = setInterval(() => router.refresh(), intervalMs);
      }
    };

    const source = new EventSource("/api/runs/stream");
    let opened = false;
    const openTimer = setTimeout(() => {
      if (!opened) {
        source.close();
        startFallback();
      }
    }, SSE_OPEN_TIMEOUT_MS);

    source.onopen = () => {
      opened = true;
      clearTimeout(openTimer);
    };
    source.onmessage = () => router.refresh();
    source.onerror = () => {
      // EventSource сам переподключается; fallback нужен только если
      // соединение так и не установилось (readyState === CLOSED после
      // фатальной ошибки до первого open).
      if (!opened && source.readyState === EventSource.CLOSED) startFallback();
    };

    return () => {
      clearTimeout(openTimer);
      source.close();
      if (fallback !== undefined) clearInterval(fallback);
    };
  }, [active, intervalMs, router]);
  return null;
}
