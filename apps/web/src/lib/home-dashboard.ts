export interface HomeProject {
  id: string;
  name: string;
  domain: string;
}

export interface HomeRun {
  id: string;
  status: string;
  toolId: string | null;
  createdAt: Date;
}

export interface HomeAction {
  id: string;
  title: string;
  priority: number;
  status: string;
  dueDate: string | null;
}

export interface HomeDashboardRow {
  project: HomeProject;
  attention: number;
  failedRuns: number;
  openActions: number;
  latestRun: HomeRun | null;
  nextAction: HomeAction | null;
}

export function buildHomeDashboard(input: {
  projects: readonly HomeProject[];
  runs: Readonly<Record<string, readonly HomeRun[]>>;
  actions: Readonly<Record<string, readonly HomeAction[]>>;
}): HomeDashboardRow[] {
  return input.projects.map((project) => {
    const runs = input.runs[project.id] ?? [];
    const actions = (input.actions[project.id] ?? [])
      .filter((action) => action.status === "open" || action.status === "in_progress")
      .sort((left, right) => left.priority - right.priority || (left.dueDate ?? "9999").localeCompare(right.dueDate ?? "9999"));
    const failedRuns = runs.filter((run) => run.status === "failed" || run.status === "cancelled").length;
    return {
      project,
      attention: failedRuns + actions.length,
      failedRuns,
      openActions: actions.length,
      latestRun: runs[0] ?? null,
      nextAction: actions[0] ?? null,
    };
  }).sort((left, right) => right.attention - left.attention || left.project.name.localeCompare(right.project.name));
}
