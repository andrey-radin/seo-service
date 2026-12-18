export interface ProjectAuditOverview {
  status: "not-run" | "clean" | "findings";
  critical: number | null;
  warning: number | null;
  info: number | null;
}

export function buildProjectAuditOverview(input: {
  hasAudit: boolean;
  critical: number;
  warning: number;
  info: number;
}): ProjectAuditOverview {
  if (!input.hasAudit) {
    return { status: "not-run", critical: null, warning: null, info: null };
  }

  return {
    status: input.critical + input.warning + input.info === 0 ? "clean" : "findings",
    critical: input.critical,
    warning: input.warning,
    info: input.info,
  };
}
