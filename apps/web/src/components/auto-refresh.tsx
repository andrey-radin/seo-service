"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Мягкое автообновление RSC-страницы, пока на ней есть активные запуски.
 * router.refresh() перезапрашивает серверные данные без полной перезагрузки.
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
    const timer = setInterval(() => router.refresh(), intervalMs);
    return () => clearInterval(timer);
  }, [active, intervalMs, router]);
  return null;
}
