"use client";

import * as React from "react";
import * as RechartsPrimitive from "recharts";
import { cn } from "@/lib/utils";

export type ChartConfig = Record<
  string,
  {
    label?: React.ReactNode;
    color?: string;
  }
>;

type ChartPayloadItem = {
  name?: unknown;
  value?: unknown;
  dataKey?: unknown;
  payload?: unknown;
  color?: string;
  fill?: string;
  type?: string;
};

export function ChartContainer({
  id,
  className,
  children,
  config,
  style,
}: {
  id?: string;
  className?: string;
  children: React.ReactElement;
  config: ChartConfig;
  style?: React.CSSProperties;
}) {
  const uniqueId = React.useId().replace(/:/g, "");
  const chartId = `chart-${id ?? uniqueId}`;
  return (
    <div data-chart={chartId} className={cn("aspect-video w-full text-xs [&_.recharts-cartesian-axis-tick_text]:fill-muted-foreground [&_.recharts-cartesian-grid_line]:stroke-border/50 [&_.recharts-curve.recharts-tooltip-cursor]:stroke-border [&_.recharts-layer]:outline-hidden [&_.recharts-polar-grid_line]:stroke-border/50 [&_.recharts-radial-bar-background-sector]:fill-muted [&_.recharts-rectangle.recharts-tooltip-cursor]:fill-muted [&_.recharts-reference-line-line]:stroke-border [&_.recharts-sector]:outline-hidden [&_.recharts-surface]:outline-hidden", className)} style={style}>
      <ChartStyle id={chartId} config={config} />
      <RechartsPrimitive.ResponsiveContainer width="100%" height="100%">
        {children}
      </RechartsPrimitive.ResponsiveContainer>
    </div>
  );
}

export const ChartTooltip = RechartsPrimitive.Tooltip;
export const ChartLegend = RechartsPrimitive.Legend;

export function ChartTooltipContent({
  active,
  payload,
  label,
  labelFormatter,
  formatter,
  hideLabel,
  hideIndicator,
  nameKey,
  labelKey,
  className,
}: {
  active?: boolean;
  payload?: ChartPayloadItem[];
  label?: unknown;
  labelFormatter?: (label: unknown, payload: ChartPayloadItem[]) => React.ReactNode;
  formatter?: (value: unknown, name: unknown, item: ChartPayloadItem, index: number, payload: ChartPayloadItem[]) => React.ReactNode;
  hideLabel?: boolean;
  hideIndicator?: boolean;
  nameKey?: string;
  labelKey?: string;
  className?: string;
}) {
  if (!active || !payload?.length) return null;
  const first = payload[0];
  if (!first) return null;
  const key = labelKey ?? nameKey;
  const computedLabel = key ? (first.payload as Record<string, unknown> | undefined)?.[key] ?? first.name : label;
  return (
    <div className={cn("grid min-w-32 items-start gap-1.5 rounded-lg border border-border/50 bg-background px-2.5 py-1.5 text-xs shadow-xl", className)}>
      {!hideLabel && (
        <div className="font-medium">
          {labelFormatter ? labelFormatter(computedLabel ?? label, payload) : String(computedLabel ?? label ?? "")}
        </div>
      )}
      <div className="grid gap-1.5">
        {payload.map((item, index) => {
          const name = nameKey ? (item.payload as Record<string, unknown> | undefined)?.[nameKey] ?? item.name : item.name;
          const value = item.value;
          const color = item.color ?? item.fill ?? `var(--color-${String(name ?? "")})`;
          const formatted = formatter ? formatter(value, name, item, index, payload) : String(value ?? "");
          return (
            <div key={String(item.dataKey ?? name ?? index)} className="flex w-full items-center justify-between gap-4">
              <span className="flex items-center gap-1.5 text-muted-foreground">
                {!hideIndicator && <span className="size-2 rounded-full" style={{ background: color }} />}
                {String(name ?? "")}
              </span>
              <span className="font-medium tabular-nums">{formatted}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ChartLegendContent({ payload, nameKey }: { payload?: ChartPayloadItem[]; nameKey?: string }) {
  if (!payload?.length) return null;
  return (
    <ul className="flex flex-wrap items-center justify-center gap-4">
      {payload.map((item, index) => {
        const name = nameKey ? (item.payload as Record<string, unknown> | undefined)?.[nameKey] ?? item.name : item.name;
        const color = item.color ?? item.fill ?? `var(--color-${String(name ?? "")})`;
        return (
          <li key={String(item.dataKey ?? name ?? index)} className="flex items-center gap-1.5 text-muted-foreground">
            <span className="size-2 rounded-full" style={{ background: color }} />
            {String(name ?? "")}
          </li>
        );
      })}
    </ul>
  );
}

function ChartStyle({ id, config }: { id: string; config: ChartConfig }) {
  const styles = React.useMemo(() => {
    const colorEntries = Object.entries(config)
      .map(([key, cfg]) => (cfg.color ? `--color-${key}: ${cfg.color};` : null))
      .filter(Boolean)
      .join(" ");
    if (!colorEntries) return null;
    return `[data-chart=${id}] { ${colorEntries} }`;
  }, [id, config]);
  if (!styles) return null;
  return <style dangerouslySetInnerHTML={{ __html: styles }} />;
}
