"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

type DeviceDefault = "desktop" | "mobile" | "tablet";

interface ProjectFormSettings {
  region?: string[];
  deviceDefault?: DeviceDefault;
  renderJs?: boolean;
}

interface ProjectFormProps {
  project?: {
    id: string;
    name: string;
    domain: string;
    settings: ProjectFormSettings;
  };
}

/** Minimal create/edit onboarding flow backed by the authenticated project API. */
export default function ProjectForm({ project }: ProjectFormProps) {
  const router = useRouter();
  const [name, setName] = useState(project?.name ?? "");
  const [domain, setDomain] = useState(project?.domain ?? "");
  const [region, setRegion] = useState(project?.settings.region?.join(", ") ?? "213");
  const [deviceDefault, setDeviceDefault] = useState<DeviceDefault>(
    project?.settings.deviceDefault ?? "desktop",
  );
  const [renderJs, setRenderJs] = useState(project?.settings.renderJs ?? false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(false);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSaved(false);
    setLoading(true);
    const payload = {
      name,
      domain,
      settings: {
        region: region.split(",").map((value) => value.trim()).filter(Boolean),
        deviceDefault,
        renderJs,
      },
    };
    try {
      const response = await fetch(project ? `/api/projects/${project.id}` : "/api/projects", {
        method: project ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await response.json()) as {
        error?: string;
        project?: { id: string };
      };
      if (!response.ok) {
        setError(data.error ?? "Не удалось сохранить проект");
        return;
      }
      if (project) {
        setSaved(true);
        router.refresh();
      } else if (data.project) {
        router.push(`/projects/${data.project.id}`);
        router.refresh();
      }
    } catch {
      setError("Ошибка сети");
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div>
        <label htmlFor="project-name" className="block text-sm font-medium text-foreground/80">
          Название
        </label>
        <input
          id="project-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          maxLength={160}
          className="mt-1 w-full rounded-md border border-border px-3 py-2"
          placeholder="Мой сайт"
        />
      </div>
      <div>
        <label htmlFor="project-domain" className="block text-sm font-medium text-foreground/80">
          Домен
        </label>
        <input
          id="project-domain"
          value={domain}
          onChange={(event) => setDomain(event.target.value)}
          required
          maxLength={253}
          className="mt-1 w-full rounded-md border border-border px-3 py-2"
          placeholder="example.ru"
        />
        <p className="mt-1 text-xs text-muted-foreground">Можно указать адрес страницы — сохраним только домен.</p>
      </div>
      <div>
        <label htmlFor="project-region" className="block text-sm font-medium text-foreground/80">
          Регионы Яндекса (ID через запятую)
        </label>
        <input
          id="project-region"
          value={region}
          onChange={(event) => setRegion(event.target.value)}
          className="mt-1 w-full rounded-md border border-border px-3 py-2"
          placeholder="213, 2"
        />
      </div>
      <div>
        <label htmlFor="project-device" className="block text-sm font-medium text-foreground/80">
          Устройство по умолчанию
        </label>
        <select
          id="project-device"
          value={deviceDefault}
          onChange={(event) => setDeviceDefault(event.target.value as DeviceDefault)}
          className="mt-1 w-full rounded-md border border-border px-3 py-2"
        >
          <option value="desktop">Компьютер</option>
          <option value="mobile">Телефон</option>
          <option value="tablet">Планшет</option>
        </select>
      </div>
      <label className="flex items-center gap-2 text-sm text-foreground/80">
        <input
          type="checkbox"
          checked={renderJs}
          onChange={(event) => setRenderJs(event.target.checked)}
        />
        Рендерить JavaScript при проверке
      </label>
      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
      {saved && <p role="status" className="text-sm text-emerald-400">Изменения сохранены</p>}
      <button
        type="submit"
        disabled={loading}
        className="rounded-md bg-emerald-600 px-4 py-2 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
      >
        {loading ? "Сохранение…" : project ? "Сохранить изменения" : "Создать проект"}
      </button>
    </form>
  );
}
