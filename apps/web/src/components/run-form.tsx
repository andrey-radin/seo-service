"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { Route } from "next";
import {
  formValuesToInputs,
  type FormField,
  type KeywordSetChoice,
  type PromptSetChoice,
  type RegionChoice,
  type RunFormProject,
  type RunFormSpec,
} from "@/lib/run-form-spec";

function splitCodes(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(/[\n,;]+/)
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

/** Грамматика русского «N запуск(а/ов)» и «N регион(а/ов)». */
function decline(n: number, one: string, few: string, many: string): string {
  const rest100 = n % 100;
  const rest10 = n % 10;
  if (rest100 >= 11 && rest100 <= 14) return many;
  if (rest10 === 1) return one;
  if (rest10 >= 2 && rest10 <= 4) return few;
  return many;
}

function runCountWord(n: number): string {
  return decline(n, "запуск", "запуска", "запусков");
}

function regionCountWord(n: number): string {
  return decline(n, "регион", "региона", "регионов");
}

/** Форма запуска: поля из схемы инструмента, проект, отправка в /api/runs. */
export default function RunForm({
  spec,
  projects,
  regions,
  keywordSetsByProject,
  promptSetsByProject,
  initialProjectId,
  redirectTo,
}: {
  spec: RunFormSpec;
  projects: RunFormProject[];
  regions: RegionChoice[];
  keywordSetsByProject: Record<string, KeywordSetChoice[]>;
  promptSetsByProject: Record<string, PromptSetChoice[]>;
  initialProjectId?: string;
  redirectTo?: string;
}) {
  const router = useRouter();
  // Без initialProjectId не подставляем projects[0] молча: запуск в чужой
  // проект — частая ошибка. Оставляем «— без проекта —», пользователь выбирает сам.
  const defaultProjectId = projects.some((project) => project.id === initialProjectId)
    ? initialProjectId!
    : "";
  const [values, setValues] = useState<Record<string, string>>(() => {
    const initial = Object.fromEntries(spec.fields.map((field) => [field.name, field.defaultValue]));
    // Регион — самый частый обязательный выбор: подставляем регион проекта.
    for (const field of spec.fields) {
      if (field.kind === "regions" && !initial[field.name]) {
        const project = projects.find((item) => item.id === defaultProjectId);
        initial[field.name] = project?.regions?.[0] ?? regions[0]?.code ?? "213";
      }
    }
    return initial;
  });
  const [projectId, setProjectId] = useState<string>(defaultProjectId);
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadNote, setUploadNote] = useState<string | null>(null);

  const activeProject = projects.find((project) => project.id === projectId);
  const keywordSets = keywordSetsByProject[projectId] ?? [];
  const promptSets = promptSetsByProject[projectId] ?? [];

  const selectedRegionCodes = useMemo(() => {
    const field = spec.fields.find((item) => item.kind === "regions");
    return field ? splitCodes(values[field.name]) : [];
  }, [spec.fields, values]);

  // При смене проекта сбрасываем наборы (они принадлежат проекту) и регион,
  // если он не выбран вручную.
  useEffect(() => {
    setValues((prev) => {
      const next = { ...prev };
      for (const field of spec.fields) {
        if (field.kind === "keywordSet" || field.kind === "promptSet" || field.kind === "importFile") next[field.name] = "";
        if (field.kind === "regions" && splitCodes(prev[field.name]).length === 0) {
          next[field.name] = activeProject?.regions?.[0] ?? regions[0]?.code ?? "213";
        }
      }
      return next;
    });
  }, [projectId]);

  function setValue(name: string, value: string) {
    setValues((prev) => ({ ...prev, [name]: value }));
  }

  function toggleInList(name: string, value: string) {
    setValues((prev) => {
      const current = splitCodes(prev[name]);
      const next = current.includes(value)
        ? current.filter((item) => item !== value)
        : [...current, value];
      return { ...prev, [name]: next.join(",") };
    });
  }

  function onSetSelected(field: FormField, setId: string) {
    setValues((prev) => {
      const next = { ...prev, [field.name]: setId };
      if (field.kind === "keywordSet") {
        const set = keywordSets.find((item) => item.id === setId);
        if (set && "keywordCount" in next) next.keywordCount = String(set.keywordCount);
      }
      if (field.kind === "promptSet") {
        const set = promptSets.find((item) => item.id === setId);
        if (set && "promptCount" in next) next.promptCount = String(set.promptCount);
      }
      return next;
    });
  }

  async function onImportFilePicked(field: FormField, file: File) {
    setUploadNote(null);
    setError(null);
    setUploading(true);
    try {
      if (!projectId) {
        setError("Сначала выберите проект");
        return;
      }
      const kind =
        spec.id === "ai_bot_logs"
          ? "generic"
          : spec.id === "topvisor_import"
            ? "topvisor"
            : values.kind === "urls" || values.kind === "generic"
              ? values.kind
              : "keywords";
      const body = new FormData();
      body.append("projectId", projectId);
      body.append("kind", kind);
      body.append("file", file);
      const response = await fetch("/api/import-files", { method: "POST", body });
      const data = (await response.json()) as { importFileId?: string; originalName?: string; error?: string };
      if (!response.ok || typeof data.importFileId !== "string") {
        setError(data.error ?? "Не удалось загрузить файл импорта");
        return;
      }
      if (field.kind === "importFile") {
        setValue(field.name, data.importFileId);
      } else {
        setValue(
          field.name,
          JSON.stringify(
            [{ importFileId: data.importFileId, originalName: data.originalName ?? file.name }],
            null,
            2,
          ),
        );
      }
      setUploadNote(`${field.label}: файл загружен (${file.name})`);
    } catch {
      setError("Ошибка сети при загрузке файла импорта");
    } finally {
      setUploading(false);
    }
  }

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setIssues([]);

    const converted = formValuesToInputs(spec, values, projectId || null);
    if (converted.issues.length > 0) {
      setIssues(converted.issues);
      return;
    }

    setLoading(true);
    try {
      let created = 0;
      for (const input of converted.inputs) {
        const response = await fetch("/api/runs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kind: spec.kind,
            id: spec.id,
            projectId: projectId || null,
            input,
          }),
        });
        const data = (await response.json()) as {
          error?: string;
          issues?: string[];
          runId?: string;
        };
        if (!response.ok) {
          setError(data.error ?? "Не удалось поставить запуск");
          setIssues(data.issues ?? []);
          if (created > 0) {
            setError(
              `Создано запусков: ${created}. Затем ошибка: ${data.error ?? "не удалось поставить запуск"}`,
            );
          }
          setLoading(false);
          return;
        }
        created += 1;
      }
      router.push((redirectTo ?? "/runs") as Route);
      router.refresh();
    } catch {
      setError("Ошибка сети");
      setLoading(false);
    }
  }

  const regionField = spec.fields.find((field) => field.kind === "regions");
  const runCount = regionField ? Math.max(1, selectedRegionCodes.length) : 1;

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {spec.acceptsProject && (
        <div>
          <label htmlFor="rf-project" className="block text-sm font-medium text-foreground/80">Проект</label>
          <select
            id="rf-project"
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            disabled={Boolean(initialProjectId)}
            className="mt-1 w-full rounded-lg border border-border px-3 py-2"
          >
            <option value="">— без проекта —</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name} ({project.domain})
              </option>
            ))}
          </select>
          {activeProject && activeProject.regions.length > 0 && (
            <p className="mt-1 text-xs text-muted-foreground">
              Регион проекта по умолчанию: {activeProject.regions.join(", ")}
            </p>
          )}
        </div>
      )}

      {spec.fields.map((field) => {
        const requiresProject = Boolean(field.requiresProject);
        const noProject = requiresProject && !projectId;

        return (
          <div key={field.name}>
            {field.kind === "regions" || field.kind === "multiEnum" ? (
              <span
                id={`rf-${field.name}-label`}
                className="block text-sm font-medium text-foreground/80"
              >
                {field.label}
                {field.required && <span className="ml-1 text-danger">*</span>}
              </span>
            ) : (
              <label
                htmlFor={`rf-${field.name}`}
                className="block text-sm font-medium text-foreground/80"
              >
                {field.label}
                {field.required && <span className="ml-1 text-danger">*</span>}
              </label>
            )}

            {field.kind === "regions" ? (
              <div
                role="group"
                aria-labelledby={`rf-${field.name}-label`}
                className="mt-1 rounded-lg border border-border p-3"
              >
                <div className="grid max-h-44 grid-cols-1 gap-x-4 gap-y-1 overflow-y-auto sm:grid-cols-2">
                  {regions.map((region) => {
                    const checked = selectedRegionCodes.includes(region.code);
                    return (
                      <label
                        key={region.code}
                        className="flex cursor-pointer items-center gap-2 text-sm text-foreground/80"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleInList(field.name, region.code)}
                          className="h-4 w-4 rounded border-border text-success"
                        />
                        <span>{region.name}</span>
                      </label>
                    );
                  })}
                </div>
                {selectedRegionCodes.length === 0 && (
                  <p className="mt-2 text-xs text-warning">Выберите хотя бы один регион.</p>
                )}
                {selectedRegionCodes.length > 1 && (
                  <p className="mt-2 text-xs text-success">
                    Выбрано регионов: {selectedRegionCodes.length} — будет создано{" "}
                    {runCountWord(selectedRegionCodes.length)} по одному на каждый.
                  </p>
                )}
              </div>
            ) : field.kind === "regionSelect" ? (
              <select
                id={`rf-${field.name}`}
                value={values[field.name] ?? ""}
                onChange={(e) => setValue(field.name, e.target.value)}
                className="mt-1 w-full rounded-lg border border-border px-3 py-2"
              >
                <option value="">— не выбрано —</option>
                {regions.map((region) => (
                  <option key={region.code} value={region.code}>
                    {region.name}
                  </option>
                ))}
              </select>
            ) : field.kind === "keywordSet" || field.kind === "promptSet" ? (
              <div className="mt-1">
                <select
                  id={`rf-${field.name}`}
                  value={values[field.name] ?? ""}
                  disabled={noProject || (field.kind === "keywordSet" ? keywordSets.length === 0 : promptSets.length === 0)}
                  onChange={(e) => onSetSelected(field, e.target.value)}
                  className="w-full rounded-lg border border-border px-3 py-2 disabled:bg-muted disabled:text-muted-foreground"
                >
                  <option value="">— выберите набор —</option>
                  {field.kind === "keywordSet"
                    ? keywordSets.map((set) => (
                        <option key={set.id} value={set.id}>
                          {set.name} · {set.keywordCount} фраз
                        </option>
                      ))
                    : promptSets.map((set) => (
                        <option key={set.id} value={set.id}>
                          {set.name} · {set.promptCount} промптов
                        </option>
                      ))}
                </select>
                {noProject && (
                  <p className="mt-1 text-xs text-warning">Сначала выберите проект.</p>
                )}
                {!noProject && field.kind === "keywordSet" && keywordSets.length === 0 && (
                  <p className="mt-1 text-xs text-warning">
                    У проекта нет наборов фраз — запустите «Семантику» или импорт.
                  </p>
                )}
                {!noProject && field.kind === "promptSet" && promptSets.length === 0 && (
                  <p className="mt-1 text-xs text-warning">
                    У проекта нет наборов промптов — создайте их в нейро-мониторинге.
                  </p>
                )}
              </div>
            ) : field.kind === "enum" ? (
              <select
                id={`rf-${field.name}`}
                value={values[field.name] ?? ""}
                onChange={(e) => setValue(field.name, e.target.value)}
                className="mt-1 w-full rounded-lg border border-border px-3 py-2"
              >
                {!field.required && <option value="">— по умолчанию —</option>}
                {(field.options ?? []).map((option) => (
                  <option key={option} value={option}>
                    {field.optionLabels?.[option] ?? option}
                  </option>
                ))}
              </select>
            ) : field.kind === "multiEnum" ? (
              <div
                role="group"
                aria-labelledby={`rf-${field.name}-label`}
                className="mt-1 rounded-lg border border-border p-3"
              >
                <div className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
                  {(field.options ?? []).map((option) => {
                    const checked = splitCodes(values[field.name]).includes(option);
                    return (
                      <label
                        key={option}
                        className="flex cursor-pointer items-center gap-2 text-sm text-foreground/80"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleInList(field.name, option)}
                          className="h-4 w-4 rounded border-border text-success"
                        />
                        <span>{field.optionLabels?.[option] ?? option}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            ) : field.kind === "boolean" ? (
              <select
                id={`rf-${field.name}`}
                value={values[field.name] ?? ""}
                onChange={(e) => setValue(field.name, e.target.value)}
                className="mt-1 w-full rounded-lg border border-border px-3 py-2"
              >
                <option value="">— по умолчанию —</option>
                <option value="true">Да</option>
                <option value="false">Нет</option>
              </select>
            ) : field.kind === "lines" || field.kind === "json" ? (
              <textarea
                id={`rf-${field.name}`}
                value={values[field.name] ?? ""}
                onChange={(e) => setValue(field.name, e.target.value)}
                rows={field.kind === "json" ? 6 : 5}
                spellCheck={false}
                className="mt-1 w-full rounded-lg border border-border px-3 py-2 font-mono text-xs"
              />
            ) : field.kind === "importFiles" ? (
              <div className="mt-1 space-y-1">
                <input
                  type="file"
                  accept=".csv,.tsv,.txt"
                  disabled={uploading || !projectId}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void onImportFilePicked(field, file);
                  }}
                  className="block w-full text-sm text-foreground/80 file:mr-3 file:rounded-md file:border-0 file:bg-muted file:px-3 file:py-2 file:text-sm hover:file:bg-muted"
                />
                <textarea
                  id={`rf-${field.name}`}
                  value={values[field.name] ?? ""}
                  onChange={(e) => setValue(field.name, e.target.value)}
                  rows={3}
                  spellCheck={false}
                  className="w-full rounded-lg border border-border px-3 py-2 font-mono text-xs"
                />
                {uploading && <p className="text-xs text-muted-foreground">Загружаем файл…</p>}
                {uploadNote && !uploading && <p className="text-xs text-success">{uploadNote}</p>}
              </div>
            ) : field.kind === "importFile" ? (
              <div className="mt-1 space-y-1">
                <input
                  type="file"
                  accept=".log,.gz"
                  disabled={uploading || !projectId}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void onImportFilePicked(field, file);
                  }}
                  className="block w-full text-sm text-foreground/80 file:mr-3 file:rounded-md file:border-0 file:bg-muted file:px-3 file:py-2 file:text-sm hover:file:bg-muted"
                />
                <input
                  id={`rf-${field.name}`}
                  type="text"
                  value={values[field.name] ?? ""}
                  readOnly
                  placeholder="ID загруженного файла"
                  spellCheck={false}
                  className="w-full rounded-lg border border-border bg-muted px-3 py-2 font-mono text-xs"
                />
                {uploading && <p className="text-xs text-muted-foreground">Загружаем файл…</p>}
                {uploadNote && !uploading && <p className="text-xs text-success">{uploadNote}</p>}
              </div>
            ) : (
              <input
                id={`rf-${field.name}`}
                type={field.kind === "number" ? "number" : "text"}
                value={values[field.name] ?? ""}
                onChange={(e) => setValue(field.name, e.target.value)}
                className="mt-1 w-full rounded-lg border border-border px-3 py-2"
              />
            )}

            {field.hint && <p className="mt-1 text-xs text-muted-foreground">{field.hint}</p>}
          </div>
        );
      })}

      <div aria-live="polite">
        {issues.length > 0 && (
          <ul className="list-disc pl-5 text-sm text-danger">
            {issues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        )}
        {error && <p className="text-sm text-danger">{error}</p>}
      </div>

      <button
        type="submit"
        disabled={loading}
        className="w-full rounded-md bg-emerald-600 py-2 text-white hover:bg-emerald-500 disabled:opacity-50"
      >
        {loading
          ? "Ставим в очередь…"
          : runCount > 1
            ? `Запустить (${runCount} ${regionCountWord(runCount)})`
            : "Запустить"}
      </button>
      <p className="text-xs text-muted-foreground">
        {runCount > 1
          ? `Будет создано ${runCountWord(runCount)} — по одному на выбранный регион.`
          : "Запуск встанет в очередь на выполнение; кредиты резервируются по оценке стоимости."}
      </p>
    </form>
  );
}
