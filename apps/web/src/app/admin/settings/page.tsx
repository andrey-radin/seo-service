import { getDb } from "@/lib/db";
import { requireAdmin } from "@/lib/session";
import { serverEnv } from "@/lib/server-env";
import {
  acceptanceCounts,
  countWorkspaceUsers,
  getActiveScoringConfig,
  listAcceptancesPerUser,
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
  const db = getDb();
  const env = serverEnv();

  const [
    projects,
    regions,
    mappings,
    configVersions,
    rules,
    prefs,
    perUser,
    acceptanceTotals,
    activeScoring,
    userCount,
  ] = await Promise.all([
    listProjectSettings(db, user.workspaceId),
    listRegions(db),
    listImportMappings(db, user.workspaceId),
    listConfigVersions(db),
    listNotificationRules(db, user.workspaceId),
    listNotificationPrefs(db, user.workspaceId),
    listAcceptancesPerUser(db, user.workspaceId),
    acceptanceCounts(db),
    getActiveScoringConfig(db),
    countWorkspaceUsers(db, user.workspaceId),
  ]);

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
      <h1 className="text-xl font-semibold text-zinc-900">Настройки</h1>
      <p className="mt-2 max-w-3xl text-sm text-zinc-600">
        Состояние настроек workspace ({user.workspaceId}): настройки SERP/нейро/
        краулер/бренд живут в проектах, остальное — в таблицах. Показываем только
        то, что реально настроено.
      </p>

      {/* Per-project settings: SERP / нейро / краулер / бренд */}
      <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-4">
        <h2 className="text-base font-medium text-zinc-500">
          Проекты — SERP / нейро / краулер / бренд
        </h2>
        {projects.length === 0 ? (
          <p className="mt-3 text-sm text-zinc-500">Нет проектов в workspace.</p>
        ) : (
          <ul className="mt-3 divide-y divide-zinc-100">
            {projects.map((project) => (
              <li key={project.id} className="py-3 text-sm">
                <div className="flex items-baseline justify-between">
                  <span className="font-medium text-zinc-900">{project.name}</span>
                  <span className="font-mono text-xs text-zinc-400">{project.domain}</span>
                </div>
                <dl className="mt-2 grid gap-x-6 gap-y-1 sm:grid-cols-2">
                  <div className="flex justify-between text-xs">
                    <dt className="text-zinc-500">Регион</dt>
                    <dd className="text-zinc-800">
                      {project.settings.region.length > 0
                        ? project.settings.region.join(", ")
                        : "не задан"}
                    </dd>
                  </div>
                  <div className="flex justify-between text-xs">
                    <dt className="text-zinc-500">Устройство</dt>
                    <dd className="text-zinc-800">
                      {DEVICE_LABELS[project.settings.deviceDefault] ?? project.settings.deviceDefault}
                    </dd>
                  </div>
                  <div className="flex justify-between text-xs">
                    <dt className="text-zinc-500">Рендер JS</dt>
                    <dd className="text-zinc-800">
                      {project.settings.renderJs ? "включён" : "выключен"}
                    </dd>
                  </div>
                  <div className="flex justify-between text-xs">
                    <dt className="text-zinc-500">robots.txt</dt>
                    <dd className="text-zinc-800">
                      {ROBOTS_LABELS[project.settings.robotsPolicy] ?? project.settings.robotsPolicy}
                    </dd>
                  </div>
                  <div className="flex justify-between text-xs">
                    <dt className="text-zinc-500">Авторизованный краулинг</dt>
                    <dd className="text-zinc-800">
                      {project.settings.authCrawlRef ? "задан ref" : "не задан"}
                    </dd>
                  </div>
                  <div className="flex justify-between text-xs">
                    <dt className="text-zinc-500">Срок хранения evidence (дн)</dt>
                    <dd className="text-zinc-800">
                      {stateLabel(project.settings.evidenceRetentionDays)}
                    </dd>
                  </div>
                  <div className="flex justify-between text-xs">
                    <dt className="text-zinc-500">Нейро-проверка</dt>
                    <dd className="text-zinc-800">
                      {project.settings.neuroEnabled ? "включена" : "выключена"}
                    </dd>
                  </div>
                  <div className="flex justify-between text-xs">
                    <dt className="text-zinc-500">Метод SERP по умолчанию</dt>
                    <dd className="text-zinc-800">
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
        <p className="mt-3 text-xs text-zinc-400">
          Бренд-настройки (название, домен) — часть проекта; отдельной таблицы
          под них нет.
        </p>
      </section>

      {/* Env defaults: crawler / serp / neuro / browser */}
      <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-4">
        <h2 className="text-base font-medium text-zinc-500">Значения по умолчанию (окружение)</h2>
        <ul className="mt-3 divide-y divide-zinc-100">
          {envStatus.map((item) => (
            <li key={item.name} className="flex items-center justify-between py-1.5 text-sm">
              <span className="text-zinc-700">{item.name}</span>
              <span className="font-mono text-xs text-zinc-600">{item.value}</span>
            </li>
          ))}
        </ul>
      </section>

      {/* Regions */}
      <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-4">
        <h2 className="text-base font-medium text-zinc-500">Регионы ({regions.length})</h2>
        {regions.length === 0 ? (
          <p className="mt-3 text-sm text-zinc-500">Каталог регионов пуст.</p>
        ) : (
          <ul className="mt-3 max-h-64 overflow-y-auto divide-y divide-zinc-100">
            {regions.map((region) => (
              <li key={region.id} className="flex items-center justify-between py-1 text-sm">
                <span className="text-zinc-700">
                  {region.nameRu}{" "}
                  <span className="text-xs text-zinc-400">
                    ({region.engine} · {region.code})
                  </span>
                </span>
                <span className="text-xs text-zinc-400">{region.country ?? ""}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* TopVisor mappings */}
      <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-4">
        <h2 className="text-base font-medium text-zinc-500">
          TopVisor: маппинги импорта ({mappings.length})
        </h2>
        {mappings.length === 0 ? (
          <p className="mt-3 text-sm text-zinc-500">Маппинги импорта не заданы.</p>
        ) : (
          <ul className="mt-3 divide-y divide-zinc-100">
            {mappings.map((mapping) => (
              <li key={mapping.id} className="flex items-center justify-between py-1.5 text-sm">
                <div>
                  <span className="text-zinc-800">{mapping.name}</span>
                  <span className="ml-2 rounded bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600">
                    {mapping.kind}
                  </span>
                  {mapping.projectName && (
                    <span className="ml-2 text-xs text-zinc-400">проект: {mapping.projectName}</span>
                  )}
                </div>
                <span className="text-xs text-zinc-500">
                  {mapping.mappingKeys} правил · обновлён{" "}
                  {mapping.updatedAt.toLocaleString("ru-RU")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Scoring / rules */}
      <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-4">
        <h2 className="text-base font-medium text-zinc-500">Скоринг и правила</h2>
        <p className="mt-2 text-sm text-zinc-700">
          Активный скоринг-конфиг:{" "}
          <span className="font-semibold">{activeScoring ? activeScoring.version : "не задан"}</span>
        </p>
        <p className="mt-1 text-xs text-zinc-400">
          Версий конфигов в истории: {migrationCount} (scoring: {scoringVersions.length},
          ruleset: {rulesVersions.length}).
        </p>
        {configVersions.length > 0 && (
          <ul className="mt-3 max-h-48 space-y-1 overflow-y-auto">
            {configVersions.map((version, index) => (
              <li key={`${version.kind}-${version.version}-${index}`} className="text-xs text-zinc-600">
                <span className="font-mono">{version.kind}</span>{" "}
                <span className="font-semibold">{version.version}</span>
                {version.notes ? ` — ${version.notes}` : ""}
                <span className="ml-2 text-zinc-400">
                  {version.activeFrom.toLocaleString("ru-RU")}
                  {version.activeTo ? ` → ${version.activeTo.toLocaleString("ru-RU")}` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Notifications */}
      <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-4">
        <h2 className="text-base font-medium text-zinc-500">
          Уведомления: правила ({rules.length}) и предпочтения
        </h2>
        {rules.length === 0 ? (
          <p className="mt-3 text-sm text-zinc-500">Правила уведомлений не заданы.</p>
        ) : (
          <ul className="mt-3 max-h-64 divide-y divide-zinc-100 overflow-y-auto">
            {rules.map((rule) => (
              <li key={rule.kind} className="flex items-center justify-between py-1 text-sm">
                <span className="text-zinc-700">{rule.kind}</span>
                <span className="text-xs text-zinc-500">
                  {rule.enabled ? "вкл" : "выкл"} · {rule.severity} · дедуп{" "}
                  {rule.dedupWindowMinutes} мин
                </span>
              </li>
            ))}
          </ul>
        )}
        {prefs.length === 0 ? (
          <p className="mt-3 text-sm text-zinc-500">
            Пользовательские предпочтения уведомлений не заданы.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-zinc-100">
            {prefs.map((pref) => (
              <li key={`${pref.userId}-${pref.projectName ?? "ws"}`} className="py-1.5 text-sm">
                <span className="text-zinc-800">{pref.userName}</span>
                <span className="ml-2 text-xs text-zinc-400">
                  {pref.userEmail}
                  {pref.projectName ? ` · проект: ${pref.projectName}` : " · workspace"}
                </span>
                <span className="ml-2 text-xs text-zinc-500">
                  событий настроено: {Object.keys(pref.events).length}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Acceptances */}
      <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-4">
        <h2 className="text-base font-medium text-zinc-500">Согласия (§25)</h2>
        <p className="mt-2 text-sm text-zinc-700">
          Пользователей в workspace: <span className="font-semibold">{userCount}</span> · приняли
          отмеченные согласия:
        </p>
        {perUser.length === 0 ? (
          <p className="mt-3 text-sm text-zinc-500">Согласия ещё никто не принимал.</p>
        ) : (
          <ul className="mt-3 divide-y divide-zinc-100">
            {perUser.map((item) => (
              <li key={item.userEmail} className="py-1.5 text-sm">
                <span className="text-zinc-800">
                  {item.userName} ({item.userEmail})
                </span>
                <span className="ml-2 text-xs text-zinc-500">
                  принято: {item.kinds.length > 0 ? item.kinds.join(", ") : "нет"}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-xs text-zinc-400">
          Всего принятий по видам:{" "}
          {Object.keys(acceptanceTotals).length > 0
            ? Object.entries(acceptanceTotals)
                .map(([kind, count]) => `${kind}: ${count}`)
                .join(", ")
            : "—"}
        </p>
      </section>
    </>
  );
}
