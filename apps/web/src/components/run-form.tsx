"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { formValuesToInput, type RunFormSpec } from "@/lib/run-form-spec";

export interface ProjectOption {
  id: string;
  name: string;
  domain: string;
}

/** Форма запуска: поля из схемы инструмента, проект, отправка в /api/runs. */
export default function RunForm({
  spec,
  projects,
}: {
  spec: RunFormSpec;
  projects: ProjectOption[];
}) {
  const router = useRouter();
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(spec.fields.map((field) => [field.name, field.defaultValue])),
  );
  const [projectId, setProjectId] = useState<string>(projects[0]?.id ?? "");
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  // Патч v3.8.1 §5: окно ai_bot_logs — загрузка файла лога на сервер.
  const [uploading, setUploading] = useState(false);
  const [uploadNote, setUploadNote] = useState<string | null>(null);

  async function onFilePicked(field: { name: string; label: string }, file: File) {
    setUploadNote(null);
    setError(null);
    setUploading(true);
    try {
      const body = new FormData();
      body.append("file", file);
      const response = await fetch("/api/uploads", { method: "POST", body });
      const data = (await response.json()) as { path?: string; error?: string };
      if (!response.ok || typeof data.path !== "string") {
        setError(data.error ?? "Не удалось загрузить файл");
        return;
      }
      setValues((prev) => ({ ...prev, [field.name]: data.path as string }));
      setUploadNote(`${field.label}: файл загружен (${file.name})`);
    } catch {
      setError("Ошибка сети при загрузке файла");
    } finally {
      setUploading(false);
    }
  }

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setIssues([]);

    const converted = formValuesToInput(spec, values, projectId || null);
    if (converted.issues.length > 0) {
      setIssues(converted.issues);
      return;
    }

    setLoading(true);
    try {
      const response = await fetch("/api/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: spec.kind,
          id: spec.id,
          projectId: projectId || null,
          input: converted.input,
        }),
      });
      const data = (await response.json()) as {
        error?: string;
        issues?: string[];
        missingAcceptances?: string[];
        runId?: string;
      };
      if (!response.ok) {
        setError(data.error ?? "Не удалось поставить запуск");
        setIssues(data.issues ?? []);
        if (data.missingAcceptances?.length) {
          setError(
            `${data.error ?? "Требуется принятие рисков"}: ${data.missingAcceptances.join(", ")} — примите их в «Настройках».`,
          );
        }
        setLoading(false);
        return;
      }
      router.push("/runs");
      router.refresh();
    } catch {
      setError("Ошибка сети");
      setLoading(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {spec.acceptsProject && (
        <div>
          <label className="block text-sm font-medium text-zinc-700">Проект</label>
          <select
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            className="mt-1 w-full rounded-md border border-zinc-300 px-3 py-2"
          >
            <option value="">— без проекта —</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name} ({project.domain})
              </option>
            ))}
          </select>
        </div>
      )}

      {spec.fields.map((field) => (
        <div key={field.name}>
          <label className="block text-sm font-medium text-zinc-700">
            {field.label}
            {field.required && <span className="ml-1 text-red-600">*</span>}
          </label>

          {field.kind === "enum" ? (
            <select
              value={values[field.name] ?? ""}
              onChange={(e) => setValues((prev) => ({ ...prev, [field.name]: e.target.value }))}
              className="mt-1 w-full rounded-md border border-zinc-300 px-3 py-2"
            >
              {!field.required && <option value="">— по умолчанию —</option>}
              {(field.options ?? []).map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          ) : field.kind === "boolean" ? (
            <select
              value={values[field.name] ?? ""}
              onChange={(e) => setValues((prev) => ({ ...prev, [field.name]: e.target.value }))}
              className="mt-1 w-full rounded-md border border-zinc-300 px-3 py-2"
            >
              <option value="">— по умолчанию —</option>
              <option value="true">да</option>
              <option value="false">нет</option>
            </select>
          ) : field.kind === "lines" || field.kind === "json" ? (
            <textarea
              value={values[field.name] ?? ""}
              onChange={(e) => setValues((prev) => ({ ...prev, [field.name]: e.target.value }))}
              rows={field.kind === "json" ? 6 : 5}
              spellCheck={false}
              className="mt-1 w-full rounded-md border border-zinc-300 px-3 py-2 font-mono text-xs"
            />
          ) : field.kind === "file" ? (
            <div className="mt-1 space-y-1">
              <input
                type="file"
                accept=".log,.gz"
                disabled={uploading}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void onFilePicked(field, file);
                }}
                className="block w-full text-sm text-zinc-700 file:mr-3 file:rounded-md file:border-0 file:bg-zinc-100 file:px-3 file:py-2 file:text-sm hover:file:bg-zinc-200"
              />
              <input
                type="text"
                value={values[field.name] ?? ""}
                onChange={(e) => setValues((prev) => ({ ...prev, [field.name]: e.target.value }))}
                placeholder="или путь к файлу на сервере"
                spellCheck={false}
                className="w-full rounded-md border border-zinc-300 px-3 py-2 font-mono text-xs"
              />
              {uploading && <p className="text-xs text-zinc-500">Загружаем файл…</p>}
              {uploadNote && !uploading && (
                <p className="text-xs text-emerald-600">{uploadNote}</p>
              )}
            </div>
          ) : (
            <input
              type={field.kind === "number" ? "number" : "text"}
              value={values[field.name] ?? ""}
              onChange={(e) => setValues((prev) => ({ ...prev, [field.name]: e.target.value }))}
              className="mt-1 w-full rounded-md border border-zinc-300 px-3 py-2"
            />
          )}

          {field.hint && <p className="mt-1 text-xs text-zinc-500">{field.hint}</p>}
        </div>
      ))}

      {issues.length > 0 && (
        <ul className="list-disc pl-5 text-sm text-red-600">
          {issues.map((issue) => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      )}
      {error && <p className="text-sm text-red-600">{error}</p>}

      <button
        type="submit"
        disabled={loading}
        className="w-full rounded-md bg-emerald-600 py-2 text-white hover:bg-emerald-500 disabled:opacity-50"
      >
        {loading ? "Ставим в очередь…" : "Запустить"}
      </button>
      <p className="text-xs text-zinc-500">
        Запуск встанет в очередь worker&apos;а; кредиты резервируются по смете
        инструмента.
      </p>
    </form>
  );
}
