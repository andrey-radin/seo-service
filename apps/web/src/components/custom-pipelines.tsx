"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Card } from "@/components/ui/card";
import { useFeedback } from "@/components/ui/feedback";
import PipelineStepBuilder, {
  draftsToSpec,
  emptyStepDraft,
  specToDrafts,
  type StepDraft,
} from "@/components/pipeline-step-builder";

/**
 * UI пользовательских пайплайнов (спека pipeline-formalization):
 * список, создание/правка spec (JSON), запуск, версии, отключение.
 */

interface PipelineHead {
  id: string;
  name: string;
  description: string | null;
  status: "active" | "disabled";
  currentVersion: number;
}

interface PipelineDetail {
  pipeline: PipelineHead;
  spec: unknown;
  version: number | null;
  versions: Array<{ version: number; createdAt: string }>;
}

const inputClass = "mt-1 w-full rounded-lg border border-border px-3 py-2 font-mono text-xs";
const labelClass = "text-sm text-foreground/80";
const primaryClass = "rounded-md bg-emerald-600 px-3 py-2 text-sm text-white hover:bg-emerald-500 disabled:opacity-50";
const secondaryClass = "rounded-lg border border-border px-3 py-2 text-sm text-foreground/80 hover:bg-muted disabled:opacity-50";

export default function CustomPipelines({
  projectId,
  initialPipelines,
  refs,
}: {
  projectId: string;
  initialPipelines: PipelineHead[];
  refs: Array<{ id: string; kind: "tool" | "pipeline"; titleRu: string }>;
}) {
  const router = useRouter();
  const feedback = useFeedback();
  const [pipelines, setPipelines] = useState(initialPipelines);
  const [openId, setOpenId] = useState<string | null>(null);
  const [detail, setDetail] = useState<PipelineDetail | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [drafts, setDrafts] = useState<StepDraft[]>(() => [emptyStepDraft(refs)]);
  const [specText, setSpecText] = useState("");
  const [runInputText, setRunInputText] = useState("{}");
  const [runVersion, setRunVersion] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function api(path: string, init?: RequestInit): Promise<{ ok: boolean; data: Record<string, unknown> }> {
    const response = await fetch(path, {
      headers: { "Content-Type": "application/json" },
      ...init,
    });
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: response.ok, data };
  }

  function issuesOf(data: Record<string, unknown>): string {
    const issues = data.issues;
    return Array.isArray(issues) ? issues.map(String).join("; ") : String(data.error ?? "Ошибка");
  }

  async function toggle(id: string): Promise<void> {
    if (openId === id) {
      setOpenId(null);
      setDetail(null);
      return;
    }
    setOpenId(id);
    setDetail(null);
    setError(null);
    const { ok, data } = await api(`/api/projects/${projectId}/pipelines/${id}`);
    if (!ok) {
      setError(issuesOf(data));
      return;
    }
    setDetail(data as unknown as PipelineDetail);
    setSpecText(JSON.stringify((data as unknown as PipelineDetail).spec ?? {}, null, 2));
    setRunVersion(String((data as unknown as PipelineDetail).version ?? ""));
    setRunInputText("{}");
  }

  async function create(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    const { spec, issues } = draftsToSpec(drafts);
    if (spec === null) {
      setError(issues.map((issue) => `шаг ${issue.index + 1}: ${issue.message}`).join("; "));
      setSaving(false);
      return;
    }
    const { ok, data } = await api(`/api/projects/${projectId}/pipelines`, {
      method: "POST",
      body: JSON.stringify({ name, description: description || undefined, spec }),
    });
    setSaving(false);
    if (!ok) {
      setError(issuesOf(data));
      return;
    }
    const pipeline = data.pipeline as PipelineHead;
    setPipelines((current) => [...current, pipeline]);
    setName("");
    setDescription("");
    setDrafts([emptyStepDraft(refs)]);
    setNotice(`Создан сценарий «${pipeline.name}» (v${pipeline.currentVersion})`);
    router.refresh();
  }

  async function saveSpec(spec: unknown): Promise<void> {
    if (!detail) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    const { ok, data } = await api(`/api/projects/${projectId}/pipelines/${detail.pipeline.id}`, {
      method: "PATCH",
      body: JSON.stringify({ spec }),
    });
    setSaving(false);
    if (!ok) {
      setError(issuesOf(data));
      return;
    }
    const pipeline = data.pipeline as PipelineHead;
    setPipelines((current) => current.map((entry) => (entry.id === pipeline.id ? pipeline : entry)));
    setNotice(`Сохранено, версия ${pipeline.currentVersion}`);
    await toggle(detail.pipeline.id);
    await toggle(detail.pipeline.id);
    router.refresh();
  }

  async function run(): Promise<void> {
    if (!detail) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    let input: Record<string, unknown>;
    try {
      input = JSON.parse(runInputText || "{}");
    } catch {
      setError("Входные параметры — невалидный JSON");
      setSaving(false);
      return;
    }
    const { ok, data } = await api(
      `/api/projects/${projectId}/pipelines/${detail.pipeline.id}/run`,
      {
        method: "POST",
        body: JSON.stringify({
          ...(runVersion ? { version: Number(runVersion) } : {}),
          input,
        }),
      },
    );
    setSaving(false);
    if (!ok) {
      setError(issuesOf(data));
      return;
    }
    setNotice(`Запуск поставлен: run ${(data as { runId?: string }).runId ?? ""} (v${String(data.pipelineVersion ?? "")})`);
    router.refresh();
  }

  async function setStatus(pipeline: PipelineHead, status: "active" | "disabled"): Promise<void> {
    setSaving(true);
    setError(null);
    const { ok, data } = await api(`/api/projects/${projectId}/pipelines/${pipeline.id}`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    });
    setSaving(false);
    if (!ok) {
      setError(issuesOf(data));
      return;
    }
    const updated = data.pipeline as PipelineHead;
    setPipelines((current) => current.map((entry) => (entry.id === updated.id ? updated : entry)));
    router.refresh();
  }

  async function remove(pipeline: PipelineHead): Promise<void> {
    const confirmed = await feedback.confirm({
      title: `Удалить сценарий «${pipeline.name}»?`,
      description: "История версий будет удалена.",
      confirmLabel: "Удалить",
      tone: "danger",
    });
    if (!confirmed) return;
    setSaving(true);
    setError(null);
    const { ok, data } = await api(`/api/projects/${projectId}/pipelines/${pipeline.id}`, {
      method: "DELETE",
    });
    setSaving(false);
    if (!ok) {
      setError(issuesOf(data));
      return;
    }
    setPipelines((current) => current.filter((entry) => entry.id !== pipeline.id));
    if (openId === pipeline.id) {
      setOpenId(null);
      setDetail(null);
    }
    feedback.toast(`Сценарий «${pipeline.name}» удалён`, "success");
    router.refresh();
  }

  return (
    <section className="mt-6 space-y-4">
      <Card className="rounded-lg border border-border bg-card p-4">
        <h3 className="font-semibold text-foreground">Из чего собирать: инструменты и сценарии</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {refs.length} доступных шагов. В описании сценария каждый шаг ссылается на идентификатор
          из списка; тип шага (инструмент или сценарий) подставляется автоматически.
        </p>
        <details className="mt-2">
          <summary className="cursor-pointer text-sm text-muted-foreground">Показать список</summary>
          <ul className="mt-2 grid max-h-48 gap-1 overflow-y-auto text-xs text-muted-foreground md:grid-cols-2">
            {refs.map((ref) => (
              <li key={`${ref.kind}:${ref.id}`}>
                <code>{ref.id}</code> <span className="text-muted-foreground">({ref.kind})</span> — {ref.titleRu}
              </li>
            ))}
          </ul>
        </details>
      </Card>

      <form className="rounded-lg border border-border bg-card p-4" onSubmit={create}>
        <h3 className="font-semibold text-foreground">Новый сценарий</h3>
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <label className={labelClass}>Название
            <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} />
          </label>
          <label className={labelClass}>Описание
            <input className={inputClass} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} />
          </label>
        </div>
        <h3 className="font-semibold text-foreground">Шаги сценария</h3>
        <div className="mt-3">
          <PipelineStepBuilder drafts={drafts} onChange={setDrafts} refs={refs} />
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          Порядок шагов и dependsOn задают последовательность; condition — условие запуска
          (путь вида input.region, project.domain, ctx.region). JSON сценария собирается
          автоматически и проверяется сервером при сохранении.
        </p>
        <button className={`${primaryClass} mt-3`} type="submit" disabled={saving}>
          Создать сценарий
        </button>
      </form>

      {error && <p role="alert" className="rounded-md bg-danger/10 p-3 text-sm text-danger">{error}</p>}
      {notice && <p className="rounded-md bg-success/10 p-3 text-sm text-success">{notice}</p>}

      <Card className="overflow-x-auto rounded-lg border border-border bg-card">
        <table className="w-full text-left text-sm">
          <thead className="text-muted-foreground">
            <tr><th className="p-3">Сценарий</th><th>Версия</th><th>Статус</th><th>Действия</th></tr>
          </thead>
          <tbody>
            {pipelines.map((pipeline) => (
              <PipelineRow
                key={pipeline.id}
                pipeline={pipeline}
                open={openId === pipeline.id}
                detail={openId === pipeline.id ? detail : null}
                specText={specText}
                setSpecText={setSpecText}
                refs={refs}
                runInputText={runInputText}
                setRunInputText={setRunInputText}
                runVersion={runVersion}
                setRunVersion={setRunVersion}
                saving={saving}
                onToggle={() => void toggle(pipeline.id)}
                onSaveSpec={(spec) => void saveSpec(spec)}
                onRun={() => void run()}
                onStatus={(status) => void setStatus(pipeline, status)}
                onDelete={() => void remove(pipeline)}
              />
            ))}
            {pipelines.length === 0 && (
              <tr><td colSpan={4} className="p-4 text-muted-foreground">Сценариев пока нет — создайте первый выше.</td></tr>
            )}
          </tbody>
        </table>
      </Card>
    </section>
  );
}

function PipelineRow({
  pipeline,
  open,
  detail,
  specText,
  setSpecText,
  refs,
  runInputText,
  setRunInputText,
  runVersion,
  setRunVersion,
  saving,
  onToggle,
  onSaveSpec,
  onRun,
  onStatus,
  onDelete,
}: {
  pipeline: PipelineHead;
  open: boolean;
  detail: PipelineDetail | null;
  specText: string;
  setSpecText: (value: string) => void;
  refs: Array<{ id: string; kind: "tool" | "pipeline"; titleRu: string }>;
  runInputText: string;
  setRunInputText: (value: string) => void;
  runVersion: string;
  setRunVersion: (value: string) => void;
  saving: boolean;
  onToggle: () => void;
  onSaveSpec: (spec: unknown) => void;
  onRun: () => void;
  onStatus: (status: "active" | "disabled") => void;
  onDelete: () => void;
}) {
  const [drafts, setDrafts] = useState<StepDraft[] | null>(null);
  const [draftIssues, setDraftIssues] = useState<string[]>([]);

  useEffect(() => {
    setDrafts(detail ? specToDrafts(detail.spec) : null);
    setDraftIssues([]);
  }, [detail]);

  function handleSaveSpec(): void {
    if (drafts !== null) {
      const { spec, issues } = draftsToSpec(drafts);
      if (spec === null) {
        setDraftIssues(issues.map((issue) => `шаг ${issue.index + 1}: ${issue.message}`));
        return;
      }
      setDraftIssues([]);
      onSaveSpec(spec);
      return;
    }
    try {
      onSaveSpec(JSON.parse(specText));
    } catch {
      setDraftIssues(["JSON сценария невалиден — исправьте текст или пересоздайте сценарий"]);
    }
  }
  return (
    <>
      <tr className="border-t border-border">
        <td className="p-3">
          <div className="font-medium text-foreground">{pipeline.name}</div>
          {pipeline.description && <div className="text-xs text-muted-foreground">{pipeline.description}</div>}
        </td>
        <td>v{pipeline.currentVersion}</td>
        <td>{pipeline.status === "active" ? "активен" : "отключён"}</td>
        <td>
          <div className="flex flex-wrap gap-2">
            <button className={secondaryClass} onClick={onToggle}>{open ? "Скрыть" : "Открыть"}</button>
            {pipeline.status === "active" && <button className={secondaryClass} disabled={saving} onClick={() => onStatus("disabled")}>Отключить</button>}
            {pipeline.status === "disabled" && <button className={secondaryClass} disabled={saving} onClick={() => onStatus("active")}>Включить</button>}
            <button className={secondaryClass} disabled={saving} onClick={onDelete}>Удалить</button>
          </div>
        </td>
      </tr>
      {open && (
        <tr className="border-t border-border bg-muted">
          <td colSpan={4} className="p-4">
            {!detail ? (
              <p className="text-sm text-muted-foreground">Загрузка…</p>
            ) : (
              <div className="grid gap-4 lg:grid-cols-2">
                <div>
                  {drafts !== null ? (
                    <>
                      <span className="text-sm text-foreground/80">Шаги сценария, версия {detail.version}</span>
                      <div className="mt-2">
                        <PipelineStepBuilder drafts={drafts} onChange={setDrafts} refs={refs} />
                      </div>
                    </>
                  ) : (
                    <label className="text-sm text-foreground/80">Сценарий, версия {detail.version} (JSON)
                      <textarea className={`${inputClass} h-64`} value={specText} onChange={(e) => setSpecText(e.target.value)} spellCheck={false} />
                    </label>
                  )}
                  {draftIssues.length > 0 && (
                    <ul className="mt-2 list-disc pl-5 text-xs text-danger">
                      {draftIssues.map((issue) => <li key={issue}>{issue}</li>)}
                    </ul>
                  )}
                  <button className={`${secondaryClass} mt-2`} disabled={saving} onClick={handleSaveSpec}>
                    Сохранить как новую версию
                  </button>
                  {detail.versions.length > 0 && (
                    <p className="mt-2 text-xs text-muted-foreground">
                      Версии: {detail.versions.map((v) => `v${v.version}`).join(", ")}
                    </p>
                  )}
                </div>
                <div>
                  <label className="text-sm text-foreground/80">Версия для запуска
                    <input className={inputClass} value={runVersion} onChange={(e) => setRunVersion(e.target.value)} placeholder={String(detail.version ?? "")} />
                  </label>
                  <label className="mt-3 block text-sm text-foreground/80">Входные параметры (JSON)
                    <textarea className={`${inputClass} h-32`} value={runInputText} onChange={(e) => setRunInputText(e.target.value)} spellCheck={false} />
                  </label>
                  <button className={`${primaryClass} mt-3`} disabled={saving || pipeline.status !== "active"} onClick={onRun}>
                    Запустить сейчас
                  </button>
                  {pipeline.status !== "active" && (
                    <p className="mt-2 text-xs text-muted-foreground">Сценарий отключён — включите, чтобы запускать.</p>
                  )}
                </div>
              </div>
            )}
          </td>
        </tr>
      )}
    </>
  );
}
