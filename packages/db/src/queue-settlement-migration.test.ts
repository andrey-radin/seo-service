import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getTableColumns } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { jobs } from "./schema";

const migrationPath = resolve(import.meta.dirname, "../migrations/0119_queue_settlement_state.sql");

function normalizeSql(source: string): string {
  return source.replace(/\s+/g, " ").trim();
}

/** Remove SQL/PL-pgSQL comments, including comments inside the DO body. */
function executableSql(source: string): string {
  let result = "";
  let index = 0;
  let blockDepth = 0;
  let quote: "'" | '"' | null = null;
  const dollarTags: string[] = [];

  while (index < source.length) {
    const char = source[index]!;
    const next = source[index + 1];

    if (blockDepth > 0) {
      if (char === "/" && next === "*") {
        blockDepth += 1;
        index += 2;
      } else if (char === "*" && next === "/") {
        blockDepth -= 1;
        index += 2;
      } else {
        result += " ";
        index += 1;
      }
      continue;
    }

    if (quote) {
      result += char;
      index += 1;
      if (char === quote) {
        if (source[index] === quote) {
          result += source[index];
          index += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }

    if (char === "-" && next === "-") {
      while (index < source.length && source[index] !== "\n") index += 1;
      result += " ";
      continue;
    }
    if (char === "/" && next === "*") {
      blockDepth = 1;
      index += 2;
      result += " ";
      continue;
    }

    const dollarTag = dollarTags.at(-1);
    if (dollarTag && source.startsWith(dollarTag, index)) {
      result += dollarTag;
      index += dollarTag.length;
      dollarTags.pop();
      continue;
    }
    if (char === "$") {
      const tag = source.slice(index).match(/^\$[A-Za-z_][A-Za-z0-9_]*\$/)?.[0];
      if (tag) {
        dollarTags.push(tag);
        result += tag;
        index += tag.length;
        continue;
      }
    }
    if (char === "'" || char === '"') {
      quote = char;
      result += char;
      index += 1;
      continue;
    }

    result += char;
    index += 1;
  }

  return normalizeSql(result);
}

/** Mask literal contents so SQL hidden in RAISE/text cannot satisfy structure checks. */
function maskStringLiterals(source: string): string {
  let result = "";
  let index = 0;
  let quote: "'" | '"' | null = null;

  while (index < source.length) {
    const char = source[index]!;
    if (quote === "'") {
      if (char === "'") {
        if (source[index + 1] === "'") {
          index += 2;
        } else {
          quote = null;
          result += "'";
          index += 1;
        }
      } else {
        index += 1;
      }
      continue;
    }
    if (quote === '"') {
      result += char;
      index += 1;
      if (char === '"') {
        if (source[index] === '"') {
          result += source[index];
          index += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (char === "'") {
      quote = "'";
      result += "'";
      index += 1;
      continue;
    }
    if (char === '"') {
      quote = '"';
      result += char;
      index += 1;
      continue;
    }
    result += char;
    index += 1;
  }

  return normalizeSql(result);
}

function structuralFragment(fragment: string): string {
  return maskStringLiterals(fragment);
}

function expectExecutableFragment(body: string, structure: string, fragment: string): void {
  expect(body, fragment).toContain(fragment);
  expect(structure, fragment).toContain(structuralFragment(fragment));
}

describe("legacy queue settlement migration contract", () => {
  it("refunds quiesced legacy reserves before installing terminal settlement fences", () => {
    const sql = readFileSync(migrationPath, "utf8");
    const normalized = executableSql(sql);
    const structure = maskStringLiterals(normalized);
    const reconciliation = normalized.match(
      /DO (\$legacy_queue_settlement\$) ([\s\S]*?) \$legacy_queue_settlement\$;/,
    );
    expect(reconciliation).not.toBeNull();
    const body = reconciliation![2]!;
    const bodyStructure = maskStringLiterals(body);
    const doStart = reconciliation!.index!;
    const doEnd = doStart + reconciliation![0].length;
    const terminalFence =
      "UPDATE public.jobs SET credits_settled = true WHERE status IN ('done', 'failed', 'dead', 'cancelled')";
    const terminalFenceIndex = normalized.indexOf(terminalFence);

    expect(sql).toContain("-- destructive: true");
    const addColumn = "ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS credits_settled boolean NOT NULL DEFAULT false;";
    expect(structure).toContain(addColumn);
    expect(structure.indexOf(addColumn)).toBeLessThan(doStart);
    expect(terminalFenceIndex).toBeGreaterThan(doEnd);
    expect(bodyStructure).not.toContain("credits_settled");
    expect(normalized.slice(doEnd).trim()).toBe(`${terminalFence};`);
    expect(normalized.match(/UPDATE public\.jobs SET credits_settled/gi)).toHaveLength(1);

    const orderedStatements = [
      "LOCK TABLE public.runs, public.jobs, public.credits, public.credit_ledger IN SHARE ROW EXCLUSIVE MODE;",
      "PERFORM r.id FROM public.runs r ORDER BY r.id FOR UPDATE OF r;",
      "PERFORM j.id, j.run_id FROM public.jobs j ORDER BY j.id FOR UPDATE OF j;",
      "PERFORM user_id, date, reserved FROM public.credits ORDER BY user_id, date FOR UPDATE;",
    ];
    let previousIndex = -1;
    for (const statement of orderedStatements) {
      const index = bodyStructure.indexOf(statement);
      expect(index, statement).toBeGreaterThan(previousIndex);
      previousIndex = index;
    }

    const guard =
      "IF EXISTS (SELECT 1 FROM public.runs r WHERE r.status IN ('queued', 'running', 'paused')) OR EXISTS (SELECT 1 FROM public.jobs j WHERE j.status IN ('queued', 'running', 'paused')) THEN RAISE EXCEPTION 'Active runs/jobs detected, aborting legacy queue settlement migration'; END IF;";
    const guardIndex = bodyStructure.indexOf(structuralFragment(guard));
    expect(guardIndex).toBeGreaterThan(previousIndex);
    expectExecutableFragment(body, bodyStructure, guard);
    const beforeGuard = bodyStructure.slice(0, guardIndex);
    expect(beforeGuard).not.toMatch(/(?:^|;\s*)(?:INSERT|UPDATE|DELETE|MERGE)\b/i);

    const ledgerProjection = "INSERT INTO public.credit_ledger (user_id, run_id, delta, reason)";
    const firstLedgerWrite = bodyStructure.indexOf(ledgerProjection);
    const secondLedgerWrite = bodyStructure.indexOf(ledgerProjection, firstLedgerWrite + 1);
    expect(firstLedgerWrite).toBeGreaterThan(guardIndex);
    expect(secondLedgerWrite).toBeGreaterThan(firstLedgerWrite);
    expect(bodyStructure.match(/INSERT INTO public\.credit_ledger \(user_id, run_id, delta, reason\)/g))
      .toHaveLength(2);

    const zeroCredits = bodyStructure.indexOf("UPDATE public.credits SET reserved = 0");
    const zeroRuns = bodyStructure.indexOf("UPDATE public.runs SET credits_reserved = 0");
    expect(zeroCredits).toBeGreaterThan(secondLedgerWrite);
    expect(zeroRuns).toBeGreaterThan(zeroCredits);

    for (const fragment of [
      "WITH ordered_runs AS (",
      "WHERE r.initiated_by = credit_row.user_id AND r.credits_reserved > 0",
      "AND r.status IN ('done', 'failed', 'partial', 'cancelled')",
      "AND COALESCE(r.manifest->>'creditDate', to_char(r.created_at AT TIME ZONE 'Europe/Moscow', 'YYYY-MM-DD')) = to_char(credit_row.credit_date, 'YYYY-MM-DD')",
      "PARTITION BY r.initiated_by ORDER BY r.id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW",
      "LEAST(run_reserved, GREATEST(0, credit_row.reserved - (cumulative_reserved - run_reserved))) AS refund_amount",
      "WHERE refund_amount > 0",
      "VALUES (allocation.user_id, allocation.run_id, allocation.refund_amount, 'refund:legacy_queue_settlement');",
      "SELECT credit_row.user_id, NULL, GREATEST(0, credit_row.reserved - refunded) AS delta, 'refund:legacy_queue_settlement'",
      "WHERE credit_row.reserved > refunded",
      "refunded := refunded + allocation.refund_amount;",
    ]) {
      expectExecutableFragment(body, bodyStructure, fragment);
    }
    expect(bodyStructure).toMatch(
      /FOR credit_row IN SELECT user_id, date AS credit_date, reserved FROM public\.credits ORDER BY user_id, date LOOP refunded := 0; FOR allocation IN/,
    );
    expect(bodyStructure).not.toContain("credit_row.user_id, NULL, credit_row.reserved");

    const column = getTableColumns(jobs).creditsSettled;
    expect(column).toBeDefined();
    expect(column.name).toBe("credits_settled");
    expect(column.notNull).toBe(true);
    expect(column.hasDefault).toBe(true);
    expect(column.default).toBe(false);
  });
});
