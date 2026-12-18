import { describe, expect, it } from "vitest";
import { buildHomeDashboard, type HomeProject, type HomeRun, type HomeAction } from "./home-dashboard";

const projects: HomeProject[] = [
  { id: "p1", name: "WOLF", domain: "wolfrus.ru" },
  { id: "p2", name: "Quiet", domain: "quiet.test" },
];
const runs: Record<string, HomeRun[]> = {
  p1: [{ id: "r1", status: "failed", toolId: "quick_audit", createdAt: new Date("2026-11-29T10:00:00Z") }],
  p2: [{ id: "r2", status: "done", toolId: "quick_audit", createdAt: new Date("2026-11-28T10:00:00Z") }],
};
const actions: Record<string, HomeAction[]> = {
  p1: [{ id: "a1", title: "Fix canonical", priority: 70, status: "open", dueDate: null }],
  p2: [],
};

describe("buildHomeDashboard", () => {
  it("prioritizes projects with failed runs and open actions", () => {
    const rows = buildHomeDashboard({ projects, runs, actions });
    expect(rows[0]).toMatchObject({ project: { id: "p1" }, attention: 2, failedRuns: 1, openActions: 1 });
    expect(rows[1]).toMatchObject({ project: { id: "p2" }, attention: 0 });
  });
});
