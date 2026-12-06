import { describe, expect, it } from "vitest";
import { buildOnboardingSteps, type OnboardingInput } from "./onboarding";

/** Спека onboarding-checklist: шаги запуска проекта. */

const PID = "11111111-2222-3333-4444-555555555555";

const empty: OnboardingInput = {
  hasAudit: false,
  keywordCount: 0,
  hasNeuro: false,
  hasPositions: false,
  activeScheduleKinds: [],
};

describe("buildOnboardingSteps", () => {
  it("пустой проект → все 5 шагов не выполнены", () => {
    const steps = buildOnboardingSteps(empty, PID);
    expect(steps).toHaveLength(5);
    expect(steps.every((s) => !s.done)).toBe(true);
    expect(steps[0]!.href).toContain(`/scenarios/full_diagnostics?project=${PID}`);
    expect(steps[4]!.href).toContain(`/projects/${PID}/monitoring`);
  });

  it("done считается по критериям спеки", () => {
    const steps = buildOnboardingSteps(
      {
        hasAudit: true,
        keywordCount: 120,
        hasNeuro: true,
        hasPositions: false,
        activeScheduleKinds: ["monitoring"],
      },
      PID,
    );
    expect(steps.map((s) => s.done)).toEqual([true, true, true, true, false]);
  });

  it("позиции без расписания тоже закрывают шаг мониторинга", () => {
    const steps = buildOnboardingSteps({ ...empty, hasPositions: true }, PID);
    expect(steps[3]!.done).toBe(true);
  });

  it("дайджест требует именно digest_weekly", () => {
    const steps = buildOnboardingSteps(
      { ...empty, activeScheduleKinds: ["monitoring", "neuro_monitoring"] },
      PID,
    );
    expect(steps[4]!.done).toBe(false);
    const withDigest = buildOnboardingSteps(
      { ...empty, activeScheduleKinds: ["digest_weekly"] },
      PID,
    );
    expect(withDigest[4]!.done).toBe(true);
  });

  it("все шаги выполнены → done=5", () => {
    const steps = buildOnboardingSteps(
      {
        hasAudit: true,
        keywordCount: 1,
        hasNeuro: true,
        hasPositions: true,
        activeScheduleKinds: ["digest_weekly"],
      },
      PID,
    );
    expect(steps.every((s) => s.done)).toBe(true);
  });
});
