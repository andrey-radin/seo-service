"use client";

import { TrendChart } from "@/components/charts";
import type { ChartPanel } from "@/lib/monitoring-charts";

/**
 * Динамика проекта на странице мониторинга: нейро-метрики, трафик,
 * позиции и скоры по прогонам. Данные агрегируются на сервере.
 */
export default function MonitoringCharts({ panels }: { panels: ChartPanel[] }) {
  if (panels.length === 0) {
    return (
      <p className="rounded-lg border border-zinc-200 bg-white px-4 py-6 text-sm text-zinc-600">
        Графиков пока нет — данные появятся после первых проверок (аудит, нейро-промпты,
        сбор позиций, Метрика/Вебмастер).
      </p>
    );
  }
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      {panels.map((panel) => (
        <section key={panel.key} className="rounded-lg border border-zinc-200 bg-white p-4">
          <h2 className="font-medium text-zinc-900">{panel.title}</h2>
          {panel.description && <p className="mt-0.5 text-xs text-zinc-500">{panel.description}</p>}
          <div className="mt-3">
            <TrendChart
              data={panel.data}
              series={panel.series}
              format={panel.format ?? "number"}
              rightFormat={panel.rightFormat}
              domain={panel.domain}
              type={panel.type ?? "area"}
              legend={panel.series.length > 1}
              height={panel.data.length > 60 ? 220 : 260}
            />
          </div>
        </section>
      ))}
    </div>
  );
}
