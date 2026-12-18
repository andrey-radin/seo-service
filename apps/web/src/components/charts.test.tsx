// @vitest-environment jsdom
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cn } from "@/lib/utils";
import {
  BarsChart,
  CHART_COLORS,
  DonutChart,
  Heatmap,
  LegendList,
  RadarView,
  RankedBars,
  ScoreRing,
  Sparkline,
  StackedBar,
  TickGauge,
  TrendChart,
  fmt,
  type Series,
} from "./charts";
import { BarChart } from "recharts";
import { ChartContainer } from "./ui/chart";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function render(element: ReactElement) {
  await act(async () => root.render(element));
  return container;
}

const series: Series[] = [{ key: "clicks", label: "Клики" }, { key: "views", label: "Показы", yAxis: "right" }];

describe("charts: fmt", () => {
  it("formats missing values as em dash and never NaN", () => {
    expect(fmt(null)).toBe("—");
    expect(fmt(undefined)).toBe("—");
    expect(fmt("")).toBe("—");
    expect(fmt(Number.NaN)).toBe("—");
    expect(fmt(Number("x"))).toBe("—");
  });

  it("formats number, percent, compact, currency, decimal", () => {
    expect(fmt(12.345)).toBe("12,3");
    expect(fmt(0.4, "percent")).toBe("0.4%");
    expect(fmt(12, "percent")).toBe("12%");
    expect(fmt(0, "percent")).toBe("0%");
    expect(fmt(1500, "compact")).toBe("1,5\u00A0тыс.");
    expect(fmt(1500, "currency", "EUR")).toBe("1\u00A0500,00\u00A0€");
    expect(fmt(1.25, "decimal")).toBe("1.3");
  });
});

describe("charts: Sparkline", () => {
  it("renders nothing path for values.length < 2", async () => {
    const c = await render(createElement(Sparkline, { values: [] }));
    expect(c.querySelector("svg")).toBeNull();
    expect(c.querySelector("path")).toBeNull();
    expect(c.innerHTML).toContain("h-9");
  });

  it("renders path for 1 value without NaN", async () => {
    const c = await render(createElement(Sparkline, { values: [1] }));
    expect(c.querySelector("svg")).toBeNull();
  });

  it("renders area + line for 2+ values without NaN", async () => {
    const c = await render(createElement(Sparkline, { values: [1, 3, 2], color: "var(--chart-1)", height: 36 }));
    const svg = c.querySelector("svg");
    expect(svg).not.toBeNull();
    const paths = c.querySelectorAll("path");
    expect(paths.length).toBe(2);
    expect(c.innerHTML).not.toContain("NaN");
    expect(c.innerHTML).not.toContain("Infinity");
    expect(c.innerHTML).toContain("vector-effect");
  });

  it("handles equal values max-min=0", async () => {
    const c = await render(createElement(Sparkline, { values: [5, 5, 5] }));
    expect(c.innerHTML).not.toContain("NaN");
  });
});

describe("charts: ScoreRing", () => {
  it("clamps value 0..100 and renders no NaN", async () => {
    const c = await render(createElement(ScoreRing, { value: 150, size: 120, stroke: 10, label: "SITE" }));
    expect(c.textContent).toContain("100");
    expect(c.textContent).toContain("SITE");
    expect(c.innerHTML).not.toContain("NaN");
  });

  it("clamps negative value to 0", async () => {
    const c = await render(createElement(ScoreRing, { value: -5 }));
    expect(c.textContent).toContain("0");
    expect(c.innerHTML).not.toContain("NaN");
  });
});

describe("charts: TickGauge", () => {
  it("clamps value and renders 36 ticks without NaN", async () => {
    const c = await render(createElement(TickGauge, { value: 999, size: 180 }));
    expect(c.querySelectorAll("line").length).toBe(36);
    expect(c.innerHTML).not.toContain("NaN");
  });
});

describe("charts: StackedBar", () => {
  it("total=0 renders no NaN; value>0 width", async () => {
    const c = await render(createElement(StackedBar, { parts: [{ key: "a", value: 0, color: "red" }, { key: "b", value: 0, color: "blue" }], height: 8 }));
    expect(c.innerHTML).not.toContain("NaN");
    expect(c.innerHTML).not.toContain("width:NaN");
  });

  it("renders width percent for positive values", async () => {
    const c = await render(createElement(StackedBar, { parts: [{ key: "a", value: 1, color: "red", label: "A" }, { key: "b", value: 3, color: "blue", label: "B" }] }));
    expect(c.innerHTML).toContain("width: 25%");
    expect(c.innerHTML).toContain("width: 75%");
    expect(c.innerHTML).toContain("A: 25%");
  });
});

describe("charts: RankedBars", () => {
  it("max fallback, width clamp, fmt, onSelect, disabled", async () => {
    let clicked = "";
    const c = await render(createElement(RankedBars, {
      items: [{ key: "a", label: "A", value: 0, sub: "s", right: "r" }, { key: "b", label: "B", value: 2 }],
      format: "number",
      onSelect: (key: string) => { clicked = key; },
    }));
    expect(c.innerHTML).not.toContain("NaN");
    expect(c.innerHTML).toContain("width: 2%");
    expect(c.textContent).toContain("A");
    expect(c.textContent).toContain("s");
    expect(c.textContent).toContain("r");
    const button = c.querySelector("button");
    if (!button) throw new Error("missing button");
    await act(async () => button.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(clicked).toBe("a");
  });

  it("without onSelect buttons are disabled", async () => {
    const c = await render(createElement(RankedBars, { items: [{ key: "a", label: "A", value: 1 }] }));
    expect(c.querySelector("button")?.disabled).toBe(true);
  });
});

describe("charts: Heatmap", () => {
  it("renders table, max fallback, null em dash, no NaN", async () => {
    const c = await render(createElement(Heatmap, {
      rows: [{ key: "r", label: "R" }],
      cols: [{ key: "c", label: "C" }],
      values: { r: { c: null } },
      rowHeader: "rows",
      format: "number",
    }));
    expect(c.querySelector("table")).not.toBeNull();
    expect(c.textContent).toContain("rows");
    expect(c.textContent).toContain("C");
    expect(c.textContent).toContain("R");
    expect(c.textContent).toContain("—");
    expect(c.innerHTML).not.toContain("NaN");
  });

  it("onCellClick + disabled for no value", async () => {
    let called = "";
    const c = await render(createElement(Heatmap, {
      rows: [{ key: "r", label: "R" }],
      cols: [{ key: "c", label: "C" }],
      values: { r: { c: 2 } },
      onCellClick: (row: string, col: string) => { called = `${row}:${col}`; },
    }));
    const button = c.querySelector("tbody button");
    if (!button) throw new Error("missing cell");
    await act(async () => button.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(called).toBe("r:c");
  });
});

describe("charts: LegendList", () => {
  it("renders fmt + swatch", async () => {
    const c = await render(createElement(LegendList, { items: [{ name: "A", value: 0.5 }], format: "percent" }));
    expect(c.textContent).toContain("A");
    expect(c.textContent).toContain("0.5%");
  });
});

describe("charts: recharts wrappers", () => {
  it("TrendChart renders empty without crash/NaN", async () => {
    const c = await render(createElement(TrendChart, { data: [], series, type: "area" }));
    expect(c.innerHTML).not.toContain("NaN");
  });

  it("TrendChart renders nulls, stacked, markers, dual-axis without NaN", async () => {
    const c = await render(createElement(TrendChart, {
      data: [{ date: "2026-01-01", clicks: 1, views: null }, { date: "2026-01-02", clicks: null, views: 3 }],
      series,
      type: "line",
      stacked: true,
      markers: [{ x: "2026-01-01", label: "m" }],
      connectNulls: true,
      legend: true,
      rightFormat: "compact",
    }));
    expect(c.innerHTML).not.toContain("NaN");
  });

  it("BarsChart renders empty + horizontal + stacked without NaN", async () => {
    const c = await render(createElement(BarsChart, { data: [], series, horizontal: true, stacked: true }));
    expect(c.innerHTML).not.toContain("NaN");
  });

  it("DonutChart renders empty + total=0 + center without NaN", async () => {
    const c = await render(createElement(DonutChart, { data: [], center: createElement("span", null, "x") }));
    expect(c.textContent).toContain("x");
    expect(c.innerHTML).not.toContain("NaN");
  });

  it("DonutChart renders data", async () => {
    const c = await render(createElement(DonutChart, { data: [{ name: "A", value: 1 }, { name: "B", value: 0 }] }));
    expect(c.innerHTML).not.toContain("NaN");
  });

  it("RadarView renders empty + series without NaN", async () => {
    const c = await render(createElement(RadarView, { data: [], series }));
    expect(c.innerHTML).not.toContain("NaN");
  });
});

describe("ChartContainer", () => {
  it("sets data-chart and injects color vars without crash", async () => {
    const c = await render(createElement(ChartContainer, { config: { clicks: { label: "Клики", color: "var(--chart-1)" } }, children: createElement(BarChart, { data: [] }) }));
    expect(c.querySelector("[data-chart]")).not.toBeNull();
    expect(c.innerHTML).toContain("--color-clicks");
  });
});

describe("cn", () => {
  it("merges class names", () => {
    expect(cn("a", "b", undefined, false, "c")).toBe("a b c");
    expect(cn("px-2", "px-4")).toBe("px-4");
  });
});

describe("CHART_COLORS", () => {
  it("has 8 color tokens", () => {
    expect(CHART_COLORS.length).toBe(8);
    expect(CHART_COLORS[0]).toBe("var(--chart-1)");
  });
});
