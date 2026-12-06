import { Badge, type BadgeTone } from "@/components/ui/badge";
import { RUN_STATUS_LABELS } from "@/lib/run-status";

const TONES: Record<string, BadgeTone> = {
  completed: "success",
  ok: "success",
  success: "success",
  done: "success",
  running: "info",
  partial: "warning",
  failed: "danger",
  error: "danger",
  dead: "danger",
};

export function statusTone(status: string): BadgeTone {
  return TONES[status] ?? "neutral";
}

export function StatusBadge({ status }: { status: string }) {
  const label = RUN_STATUS_LABELS[status] ?? status;
  return <Badge tone={statusTone(status)}>{label}</Badge>;
}
