import { getDb, withWorkspace } from "@/lib/db";
import { requireAdmin } from "@/lib/session";
import { serverEnv } from "@/lib/server-env";
import { formatMskDateTime } from "@/lib/datetime";
import {
  getActiveScoringConfig,
  listConfigVersions,
  listImportMappings,
  listNotificationPrefs,
  listNotificationRules,
  listProjectSettings,
  listRegions,
} from "@seo/db";

export const dynamic = "force-dynamic";

/**
 * §25 «Настройки»: честный статус настроек workspace.
 *
 * Настроек «под таблицы» нет для SERP/нейро/краулер/бренд — они живут в
 * `projects.settings` (JSONB) и env-константах; под регионы, TopVisor-маппинги,
 * scoring/rules-версии и уведомления таблицы есть. Показываем только то, что
 * реально есть; чего нет — пишем «не задано / не настроено». Секретов нет.
 */

const DEVICE_LABELS: Record<string, string> = {
  desktop: "десктоп",
  mobile: "мобильный",
  tablet: "планшет",
};

const ROBOTS_LABELS: Record<string, string> = {
  respect: "уважать robots.txt",
  ignore: "игнорировать robots.txt",
};

const SERP_METHOD_LABELS: Record<string, string> = {
  cloud: "облачный API",
  browser: "браузер",
  auto: "авто",
};

/** Честный статус пункта: есть значение или «по умолчанию». */
function stateLabel<T>(value: T | undefined | null, defaultLabel = "не задано"): string {
  return value === undefined || value === null ? defaultLabel : String(value);
}

export default async function AdminSettingsPage() {
  const user = await requireAdmin();
  const env = serverEnv();
  const [
    projects,
    regions,
    mappings,
    configVersions,
    rules,
    prefs,
    activeScoring,
  ] = await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const projects = await listProjectSettings(db, user.workspaceId);
    const regions = await listRegions(db);
    const mappings = await listImportMappings(db, user.workspaceId);
    const configVersions = await listConfigVersions(db);
    const rules = await listNotificationRules(db, user.workspaceId);
    const prefs = await listNotificationPrefs(db, user.workspaceId);
    const activeScoring = await getActiveScoringConfig(db);
    return [projects, regions, mappings, configVersions, rules, prefs, activeScoring] as const;
  });

  const migrationCount = configVersions.length;
  const scoringVersions = configVersions.filter((v) => v.kind === "scoring");
  const rulesVersions = configVersions.filter((v) => v.kind === "ruleset");

  const envStatus = [
    {
      name: "Краулер: User-Agent",
      value: env.CRAWL_USER_AGENT,
    },
    {
      name: "Краулер: max глубина",
      value: String(env.CRAWL_MAX_DEPTH),
    },
    {
      name: "Краулер: таймаут (мс)",
      value: String(env.CRAWL_TIMEOUT_MS),
    },
    {
      name: "Краулер: лимит тела (байт)",
      value: String(env.CRAWL_MAX_BYTES),
    },
    {
      name: "SERP: конкурентность на движок",
      value: String(env.CONCURRENCY_SERP_PER_ENGINE),
    },
    {
      name: "Нейро: конкурентность на движок",
      value: String(env.CONCURRENCY_NEURO_PER_ENGINE),
    },
    {
      name: "Браузерные сессии: максимум",
      value: String(env.BROWSER_SESSIONS_MAX),
    },
    {
      name: "Том браузерных профилей шифрован",
      value: env.BROWSER_VOLUME_ENCRYPTED ? "да" : "нет",
    },
  ];

  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight text-foreground">Настройки</h1>
      <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
        Состояние настроек workspace ({user.workspaceId}): настройки SERP/нейро/
        краулер/бренд живут в проектах, остальное — в таблицах. Показываем только
        то, что реально настроено.
      </p>

      {/* Per-project settings: SERP / нейро / краулер / бренд */}
      <section className="mt-6 rounded-lg border border-border bg-card p-4">
        <h2 className="text-base font-medium text-muted-foreground">
          Проекты — SERP / нейро / краулер / бренд
        </h2>
        {projects.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">Нет проектов в workspace.</p>
        ) : (
          <ul className="mt-3 divide-y divide-border">
            {projects.map((project) => (
              <li key={project.id} className="py-3 text-sm">
                <div className="flex items-baseline justify-between">
                  <span className="font-medium text-foreground">{project.name}</span>
                  <span className="font-mono text-xs text-muted-foreground">{project.domain}</span>
                </div>
                <dl className="mt-2 grid gap-x-6 gap-y-1 sm:grid-cols-2">
                  <div className="flex justify-between text-xs">
                    <dt className="text-muted-foreground">Регион</dt>
                    <dd className="text-foreground/90">
                      {project.settings.region.length > 0
                        ? project.settings.region.join(", ")
                        : "не задан"}
                    </dd>
                  </div>
                  <div className="flex justify-between text-xs">
                    <dt className="text-muted-foreground">Устройство</dt>
                    <dd className="text-foreground/90">
                      {DEVICE_LABELS[project.settings.deviceDefault] ?? project.settings.deviceDefault}
                    </dd>
                  </div>
                  <div className="flex justify-between text-xs">
                    <dt className="text-muted-foreground">Рендер JS</dt>
                    <dd className="text-foreground/90">
                      {project.settings.renderJs ? "включён" : "выключен"}
                    </dd>
                  </div>
                  <div className="flex justify-between text-xs">
                    <dt className="text-muted-foreground">robots.txt</dt>
                    <dd className="text-foreground/90">
                      {ROBOTS_LABELS[project.settings.robotsPolicy] ?? project.settings.robotsPolicy}
                    </dd>
                  </div>
                  <div className="flex justify-between text-xs">
                    <dt className="text-muted-foreground">Авторизованный краулинг</dt>
                    <dd className="text-foreground/90">
                      {project.settings.authCrawlRef ? "задан ref" : "не задан"}
                    </dd>
                  </div>
                  <div className="flex justify-between text-xs">
                    <dt className="text-muted-foreground">Срок хранения доказательств (дн)</dt>
                    <dd className="text-foreground/90">
                      {stateLabel(project.settings.evidenceRetentionDays)}
                    </dd>
                  </div>
                  <div className="flex justify-between text-xs">
                    <dt className="text-muted-foreground">Нейро-проверка</dt>
                    <dd className="text-foreground/90">
                      {project.settings.neuroEnabled ? "включена" : "выключена"}
                    </dd>
                  </div>
                  <div className="flex justify-between text-xs">
                    <dt className="text-muted-foreground">Метод SERP по умолчанию</dt>
                    <dd className="text-foreground/90">
                      {Object.entries(project.settings.serpMethodDefault).length === 0
                        ? "не задан"
                        : Object.entries(project.settings.serpMethodDefault)
                            .map(
                              ([engine, method]) =>
                                `${engine}: ${SERP_METHOD_LABELS[method] ?? method}`,
                            )
                            .join(", ")}
                    </dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-xs text-muted-foreground">
          Бренд-настройки (название, домен) — часть проекта; отдельной таблицы
          под них нет.
        </p>
      </section>

      {/* Env defaults: crawler / serp / neuro / browser */}
      <section className="mt-6 rounded-lg border border-border bg-card p-4">
        <h2 className="text-base font-medium text-muted-foreground">Значения по умолчанию (окружение)</h2>
        <ul className="mt-3 divide-y divide-border">
          {envStatus.map((item) => (
            <li key={item.name} className="flex items-center justify-between py-1.5 text-sm">
              <span className="text-foreground/80">{item.name}</span>
              <span className="font-mono text-xs text-muted-foreground">{item.value}</span>
            </li>
          ))}
        </ul>
      </section>

      {/* Regions */}
      <section className="mt-6 rounded-lg border border-border bg-card p-4">
        <h2 className="text-base font-medium text-muted-foreground">Регионы ({regions.length})</h2>
        {regions.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">Каталог регионов пуст.</p>
        ) : (
          <ul className="mt-3 max-h-64 overflow-y-auto divide-y divide-border">
            {regions.map((region) => (
              <li key={region.id} className="flex items-center justify-between py-1 text-sm">
                <span className="text-foreground/80">
                  {region.nameRu}{" "}
                  <span className="text-xs text-muted-foreground">
                    ({region.engine} · {region.code})
                  </span>
                </span>
                <span className="text-xs text-muted-foreground">{region.country ?? ""}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* TopVisor mappings */}
      <section className="mt-6 rounded-lg border border-border bg-card p-4">
        <h2 className="text-base font-medium text-muted-foreground">
          TopVisor: маппинги импорта ({mappings.length})
        </h2>
        {mappings.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">Маппинги импорта не заданы.</p>
        ) : (
          <ul className="mt-3 divide-y divide-border">
            {mappings.map((mapping) => (
              <li key={mapping.id} className="flex items-center justify-between py-1.5 text-sm">
                <div>
                  <span className="text-foreground/90">{mapping.name}</span>
                  <span className="ml-2 rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                    {mapping.kind}
                  </span>
                  {mapping.projectName && (
                    <span className="ml-2 text-xs text-muted-foreground">проект: {mapping.projectName}</span>
                  )}
                </div>
                <span className="text-xs text-muted-foreground">
                  {mapping.mappingKeys} правил · обновлён{" "}
                  {formatMskDateTime(mapping.updatedAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Scoring / rules */}
      <section className="mt-6 rounded-lg border border-border bg-card p-4">
        <h2 className="text-base font-medium text-muted-foreground">Скоринг и правила</h2>
        <p className="mt-2 text-sm text-foreground/80">
          Активный скоринг-конфиг:{" "}
          <span className="font-semibold">{activeScoring ? activeScoring.version : "не задан"}</span>
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          Версий конфигов в истории: {migrationCount} (scoring: {scoringVersions.length},
          ruleset: {rulesVersions.length}).
        </p>
        {configVersions.length > 0 && (
          <ul className="mt-3 max-h-48 space-y-1 overflow-y-auto">
            {configVersions.map((version, index) => (
              <li key={`${version.kind}-${version.version}-${index}`} className="text-xs text-muted-foreground">
                <span className="font-mono">{version.kind}</span>{" "}
                <span className="font-semibold">{version.version}</span>
                {version.notes ? ` — ${version.notes}` : ""}
                <span className="ml-2 text-muted-foreground">
                  {formatMskDateTime(version.activeFrom)}
                  {version.activeTo ? ` → ${formatMskDateTime(version.activeTo)}` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Notifications */}
      <section className="mt-6 rounded-lg border border-border bg-card p-4">
        <h2 className="text-base font-medium text-muted-foreground">
          Уведомления: правила ({rules.length}) и предпочтения
        </h2>
        {rules.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">Правила уведомлений не заданы.</p>
        ) : (
          <ul className="mt-3 max-h-64 divide-y divide-border overflow-y-auto">
            {rules.map((rule) => (
              <li key={rule.kind} className="flex items-center justify-between py-1 text-sm">
                <span className="text-foreground/80">{rule.kind}</span>
                <span className="text-xs text-muted-foreground">
                  {rule.enabled ? "вкл" : "выкл"} · {rule.severity} · дедуп{" "}
                  {rule.dedupWindowMinutes} мин
                </span>
              </li>
            ))}
          </ul>
        )}
        {prefs.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">
            Пользовательские предпочтения уведомлений не заданы.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-border">
            {prefs.map((pref) => (
              <li key={`${pref.userId}-${pref.projectName ?? "ws"}`} className="py-1.5 text-sm">
                <span className="text-foreground/90">{pref.userName}</span>
                <span className="ml-2 text-xs text-muted-foreground">
                  {pref.userEmail}
                  {pref.projectName ? ` · проект: ${pref.projectName}` : " · workspace"}
                </span>
                <span className="ml-2 text-xs text-muted-foreground">
                  событий настроено: {Object.keys(pref.events).length}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

    </>
  );
}
