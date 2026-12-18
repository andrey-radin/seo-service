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
      <p className="rounded-lg border border-border bg-card px-4 py-6 text-sm text-muted-foreground">
        Графиков пока нет — данные появятся после первых проверок (аудит, нейро-промпты,
        сбор позиций, Метрика/Вебмастер).
      </p>
    );
  }
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      {panels.map((panel) => (
        <section key={panel.key} className="rounded-lg border border-border bg-card p-4">
          <h2 className="font-medium text-foreground">{panel.title}</h2>
          {panel.description && <p className="mt-0.5 text-xs text-muted-foreground">{panel.description}</p>}
          <div className="mt-3">
            <TrendChart
              data={panel.data}
              series={panel.series}
              format={panel.format ?? "number"}
              rightFormat={panel.rightFormat}
              domain={panel.domain}
              type={panel.type ?? "area"}
              legend={panel.series.length > 1}
              markers={panel.markers}
              connectNulls={panel.connectNulls}
              height={panel.data.length > 60 ? 220 : 260}
            />
          </div>
        </section>
      ))}
    </div>
  );
}
