/**
 * F-T1-19: 13 бизнес-KPI из переданных метрик. Ничего не выдумывается:
 * если для показателя нет исходных чисел, значение `null` с причиной.
 */

export interface KpiResult {
  key: string;
  label: string;
  value: number | null;
  note?: string;
}

function ratio(a: number | undefined, b: number | undefined): number | null {
  return a !== undefined && b !== undefined && b !== 0 ? a / b : null;
}

export function computeKpis(metrics: Readonly<Record<string, number>>): KpiResult[] {
  const get = (key: string) => (Number.isFinite(metrics[key]) ? (metrics[key] as number) : undefined);
  const revenue = get("revenue");
  const cost = get("cost");
  const visitors = get("visitors");
  const leads = get("leads");
  const sales = get("sales");
  const clicks = get("clicks");
  const impressions = get("impressions");
  const spend = get("spend");
  const returning = get("returning_customers");
  const customers = get("customers");
  const churned = get("churned_customers");
  const lifetimeValue = get("ltv") ?? get("average_order_value");
  const orders = get("orders") ?? sales;

  const profit = revenue !== undefined && cost !== undefined ? revenue - cost : null;
  const without = (value: number | null) =>
    value === null
      ? { value: null, note: "нет исходных метрик" }
      : { value: Math.round(value * 10_000) / 10_000 };

  return [
    { key: "roi", label: "ROI", ...without(profit !== null && cost ? profit / cost : null) },
    { key: "profit", label: "Прибыль", ...without(profit) },
    { key: "cac", label: "CAC", ...without(ratio(spend, customers ?? leads)) },
    { key: "cpa", label: "CPA", ...without(ratio(spend, sales ?? orders)) },
    { key: "cpc", label: "CPC", ...without(ratio(spend, clicks)) },
    { key: "ctr", label: "CTR", ...without(ratio(clicks, impressions)) },
    { key: "cr_lead", label: "Конверсия в лид", ...without(ratio(leads, visitors)) },
    { key: "cr_sale", label: "Конверсия в продажу", ...without(ratio(sales, visitors)) },
    { key: "ltv", label: "LTV", ...without(lifetimeValue ?? null) },
    { key: "ltv_cac", label: "LTV/CAC", ...without(ratio(lifetimeValue, ratio(spend, customers ?? leads) ?? undefined)) },
    { key: "arrpu", label: "Выручка на посетителя", ...without(ratio(revenue, visitors)) },
    { key: "retention", label: "Удержание", ...without(ratio(returning, customers)) },
    { key: "churn", label: "Отток", ...without(ratio(churned, customers)) },
  ];
}
