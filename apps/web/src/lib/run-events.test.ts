import { describe, expect, it } from "vitest";
import { buildRunEventsSignature, type RunProgressRow } from "./run-events";

const base: RunProgressRow = {
  runId: "r1",
  projectId: "p1",
  status: "running",
  doneJobs: 1,
  totalJobs: 4,
  runningKinds: ["crawl"],
  runningCompleteness: 0.25,
};

describe("buildRunEventsSignature", () => {
  it("стабильна к порядку строк", () => {
    const other: RunProgressRow = { ...base, runId: "r2", status: "queued", doneJobs: 0, totalJobs: 2, runningKinds: [] };
    expect(buildRunEventsSignature([base, other])).toBe(buildRunEventsSignature([other, base]));
  });

  it("меняется при смене статуса и прогресса", () => {
    const s1 = buildRunEventsSignature([base]);
    expect(buildRunEventsSignature([{ ...base, status: "done" }])).not.toBe(s1);
    expect(buildRunEventsSignature([{ ...base, doneJobs: 2 }])).not.toBe(s1);
    expect(buildRunEventsSignature([{ ...base, runningCompleteness: 0.5 }])).not.toBe(s1);
  });

  it("пустой список → стабильная сигнатура", () => {
    expect(buildRunEventsSignature([])).toBe(buildRunEventsSignature([]));
  });
});
