import { z } from "zod";

/**
 * F4 (§21): триаж перенесённых навыков «SEO-center».
 *
 * Донор (`seo-center`) отдал каталог `packages/skills/skills/**`: 25 каталогов,
 * из них 24 с `SKILL.md` (плюс `content-factory` — только скрипт, но по смыслу
 * это навык «бриф → статья → редактор»). `smm-groups` вне скоупа ТЗ (соцсети),
 * поэтому в работе 24 навыка.
 *
 * Триаж отвечает на три вопроса по каждому навыку: **что это за тип работы**
 * (`deterministic_rules` → правило в core; `llm_rubric` → версионированная
 * рубрика; `report_section` → раздел отчёта; `data_collector` → сбор данных),
 * **в какую волну** он внедряется и **от чего зависит**. Сам `SKILL.md`
 * остаётся git-managed источником смысла: код его не исполняет.
 */

export const SKILL_KINDS = [
  "deterministic_rules",
  "llm_rubric",
  "report_section",
  "data_collector",
] as const;

export type SkillKind = (typeof SKILL_KINDS)[number];

export const SKILL_STATUSES = ["done", "todo", "blocked"] as const;

export type SkillStatus = (typeof SKILL_STATUSES)[number];

export const skillTriageSchema = z.object({
  /** Имя каталога в `packages/skills/skills/**` — он же `name` во frontmatter. */
  skillId: z.string().min(1),
  titleRu: z.string().min(1),
  kind: z.enum(SKILL_KINDS),
  wave: z.union([z.literal(1), z.literal(2)]),
  /** Другие навыки, без которых этот не имеет смысла. */
  dependsOn: z.array(z.string()).default([]),
  status: z.enum(SKILL_STATUSES),
  /** Чем навык уже закрыт в коде (id инструмента/шага) или что его блокирует. */
  coveredBy: z.string().nullable().default(null),
  /** Причина статуса `blocked`/`done` — для честности отчёта. */
  note: z.string().nullable().default(null),
  /** `false` — навык не берём (соцсети и т.п.), строка остаётся для полноты. */
  inScope: z.boolean().default(true),
});

export type SkillTriage = z.infer<typeof skillTriageSchema>;

/**
 * Реестр. Порядок — по разделам ТЗ (1.x техническое, 2.x страничные,
 * 3.x внешние, 4.x сервер/скорость, 5.x GEO, затем генерация контента).
 */
const ENTRIES: readonly SkillTriage[] = [
  // --- 1. Техническое ---
  {
    skillId: "adresa-stranits",
    titleRu: "Адреса страниц (1.1)",
    kind: "deterministic_rules",
    wave: 1,
    dependsOn: [],
    status: "done",
    coveredBy: "crawl + canonical/redirect правила",
    note: "Канонические адреса, www-дубли и редиректы считаются правилами краула.",
    inScope: true,
  },
  {
    skillId: "dublikaty-stranits",
    titleRu: "Дубликаты страниц (1.2)",
    kind: "deterministic_rules",
    wave: 1,
    dependsOn: ["adresa-stranits"],
    status: "done",
    coveredBy: "simhash + dup-rollups краула",
    note: "Близкие тексты — simhash, точные дубли — по хэшу содержимого.",
    inScope: true,
  },
  {
    skillId: "zagolovki-otklikov-servera",
    titleRu: "Заголовки откликов сервера (1.3)",
    kind: "deterministic_rules",
    wave: 1,
    dependsOn: [],
    status: "done",
    coveredBy: "правило http_status_error",
    note: "Коды ответа по каждой странице краула; 403/429 не считаются «битыми».",
    inScope: true,
  },
  {
    skillId: "indeksatsiya-sayta",
    titleRu: "Индексация сайта (1.4)",
    kind: "deterministic_rules",
    wave: 1,
    dependsOn: ["zagolovki-otklikov-servera"],
    status: "done",
    coveredBy: "robots/sitemap/llms.txt проверки",
    note: "Robots fail-closed, sitemap-парсер, llms.txt — §20.",
    inScope: true,
  },
  {
    skillId: "topologiya-ssylok",
    titleRu: "Внутренняя ссылочная топология (1.5)",
    kind: "deterministic_rules",
    wave: 1,
    dependsOn: [],
    status: "done",
    coveredBy: "finalize: inlinks/orphans + link equity",
    note: "PageRank по внутреннему графу и сироты считаются на finalize краула.",
    inScope: true,
  },

  // --- 2. Страничные ---
  {
    skillId: "tekstovyj-kontent",
    titleRu: "Текстовый контент сайта (2.1)",
    kind: "deterministic_rules",
    wave: 1,
    dependsOn: [],
    status: "done",
    coveredBy: "правило thin_content + textRatio",
    note: "Объём и доля текста в HTML; «вода» и уникальность — оценочные, LLM не имитируется.",
    inScope: true,
  },
  {
    skillId: "oformlenie-teksta",
    titleRu: "Оформление текста (2.2)",
    kind: "deterministic_rules",
    wave: 1,
    dependsOn: [],
    status: "done",
    coveredBy: "правила h1_missing/heading_order",
    note: "Структура H1–H6 по каждой странице.",
    inScope: true,
  },
  {
    skillId: "sluzhebnye-tegi",
    titleRu: "Служебные теги (2.3)",
    kind: "deterministic_rules",
    wave: 1,
    dependsOn: [],
    status: "done",
    coveredBy: "правила title_*/description_*",
    note: "Title/description: наличие, длина, дубли по сайту.",
    inScope: true,
  },
  {
    skillId: "izobrazheniya",
    titleRu: "Изображения (2.4)",
    kind: "deterministic_rules",
    wave: 2,
    dependsOn: ["adresa-stranits"],
    status: "done",
    coveredBy: "экстра-аудит category images: img_title_missing, img_legacy_format, img_lazy_missing",
    note: "alt/width/height/lazy уже видны краулу; вес и сжатие требуют дозагрузки картинок — отдельный шаг.",
    inScope: true,
  },
  {
    skillId: "ishodyashchie-ssylki",
    titleRu: "Исходящие ссылки (2.5)",
    kind: "deterministic_rules",
    wave: 2,
    dependsOn: [],
    status: "done",
    coveredBy: "экстра-аудит category outlinks: outlink_nofollow_missing, outlink_external_many (helpers/outlinks)",
    note: "Краул собирает outlinks; правила классификации (свои/внешние, nofollow/sponsored) — в extra-audit.",
    inScope: true,
  },

  // --- 3. Внешние ---
  {
    skillId: "snippety",
    titleRu: "Сниппеты (3.1)",
    kind: "data_collector",
    wave: 2,
    dependsOn: ["zagolovki-otklikov-servera"],
    status: "blocked",
    coveredBy: null,
    note: "Нужна выдача по «site:<домен>»: ждёт Yandex Cloud (EXT-01) или браузерный метод (EXT-06).",
    inScope: true,
  },
  {
    skillId: "vneshnie-ssylki",
    titleRu: "Внешние ссылки (3.2)",
    kind: "data_collector",
    wave: 2,
    dependsOn: [],
    status: "blocked",
    coveredBy: null,
    note: "Входящие ссылки без платных data-API и без прокси не собрать; источник не выдумывается (§28.8).",
    inScope: true,
  },
  {
    skillId: "audit-konkurentov",
    titleRu: "Записка по конкурентам",
    kind: "report_section",
    wave: 2,
    dependsOn: ["audit-konkurentov-vneshnij"],
    status: "done",
    coveredBy: "раздел «Конкуренты» в отчёте (manifest.competitors: SoV, близость, кандидаты)",
    note: "Донор читает таблицу-аудит из Google Sheets; у нас вход — данные проекта (конкуренты/SoV), а не внешняя таблица.",
    inScope: true,
  },
  {
    skillId: "audit-konkurentov-vneshnij",
    titleRu: "Внешний (off-site) аудит конкурентов",
    kind: "data_collector",
    wave: 2,
    dependsOn: [],
    status: "blocked",
    coveredBy: null,
    note: "Соцсети и отзовики — браузерный lane; без playwright-core (EXT-06) сбор невозможен.",
    inScope: true,
  },

  // --- 4. Сервер и скорость ---
  {
    skillId: "skorost-zagruzki",
    titleRu: "Скорость загрузки страниц (4.1)",
    kind: "data_collector",
    wave: 2,
    dependsOn: ["adresa-stranits"],
    status: "blocked",
    coveredBy: null,
    note: "CrUX/PSI требуют GOOGLE_PSI_API_KEY (EXT-03); без ключа integrations.psi честно отказывает.",
    inScope: true,
  },
  {
    skillId: "pereboi-v-rabote",
    titleRu: "Перебои в работе сайта (4.2)",
    kind: "data_collector",
    wave: 2,
    dependsOn: ["zagolovki-otklikov-servera"],
    status: "blocked",
    coveredBy: null,
    note: "Точки мониторинга по России (Ping-Admin/Check-Host) — внешний сервис; локально проверяется только доступность с одной точки.",
    inScope: true,
  },

  // --- 5. GEO/AEO ---
  {
    skillId: "geo-aeo-audit",
    titleRu: "GEO/AEO аудит (5.1)",
    kind: "deterministic_rules",
    wave: 1,
    dependsOn: ["indeksatsiya-sayta", "mikrorazmetka"],
    status: "done",
    coveredBy: "llms.txt, robots AI-ботов, schema, скоры §17.18–17.19",
    note: "Детерминированная часть §20 закрыта; нейро-цитируемость — F5 (§13).",
    inScope: true,
  },
  {
    skillId: "mikrorazmetka",
    titleRu: "Микроразметка Schema.org и OpenGraph",
    kind: "deterministic_rules",
    wave: 1,
    dependsOn: [],
    status: "done",
    coveredBy: "schema-валидация + JSON-LD генератор",
    note: "Валидация обязательных полей типов и OpenGraph-тегов.",
    inScope: true,
  },

  // --- Данные и генерация ---
  {
    skillId: "seo-metatags-extract",
    titleRu: "Выгрузка метатегов в таблицу",
    kind: "data_collector",
    wave: 1,
    dependsOn: [],
    status: "done",
    coveredBy: "краул + seo_tags (xlsx)",
    note: "Title/description/H1–H6 по страницам уже попадают в таблицу.",
    inScope: true,
  },
  {
    skillId: "seo-metatags",
    titleRu: "Составление метатегов по семантике",
    kind: "llm_rubric",
    wave: 2,
    dependsOn: ["seo-metatags-extract", "wordstat"],
    status: "done",
    coveredBy: "meta_tag_edit (llm_rubric, F-T3-05): title/description по кластеру",
    note: "Рубрика работает по кластеру из входных данных; частоты — только из кэша Wordstat (сбор ждёт EXT-01), без них — честно «данных нет».",
    inScope: true,
  },
  {
    skillId: "seo-topics",
    titleRu: "Темы для статей",
    kind: "llm_rubric",
    wave: 2,
    dependsOn: ["seo-metatags-extract", "wordstat"],
    status: "done",
    coveredBy: "topics_generate (llm_rubric, F-T3-03): темы + H2 + ключи из ядра",
    note: "Sitemap/статьи/конкуренты — входные списки; частоты Wordstat из кэша, при пустом кэше ключи без чисел (EXT-01).",
    inScope: true,
  },
  {
    skillId: "seo-articles",
    titleRu: "SEO-статьи и коммерческие тексты",
    kind: "llm_rubric",
    wave: 2,
    dependsOn: ["seo-topics", "seo-metatags"],
    status: "done",
    coveredBy: "seo_article (F-T3-03)",
    note: "Один сервисный kind content_generate на два режима; рубрика — promptVersion content.v2.",
    inScope: true,
  },
  {
    skillId: "content-factory",
    titleRu: "Контент-фабрика: бриф → статья → редактор",
    kind: "llm_rubric",
    wave: 2,
    dependsOn: ["seo-topics"],
    status: "done",
    coveredBy: "content_generate mode=article (F-T3-03)",
    note: "У донора — Python-скрипт; у нас тот же процесс в воркере, с кэшем и кредитами.",
    inScope: true,
  },
  {
    skillId: "wordstat",
    titleRu: "Wordstat: динамика частотностей",
    kind: "data_collector",
    wave: 1,
    dependsOn: [],
    status: "blocked",
    coveredBy: null,
    note: "Кэш частотностей и чтение готовы; сбор — Yandex Cloud Search API v2 (EXT-01), браузерный агент — §28.",
    inScope: true,
  },

  // --- Вне скоупа ---
  {
    skillId: "smm-groups",
    titleRu: "Группы и каналы в соцсетях",
    kind: "data_collector",
    wave: 2,
    dependsOn: [],
    status: "blocked",
    coveredBy: null,
    note: "Вне скоупа ТЗ §21 (соцсети); строка оставлена, чтобы каталог совпадал с донором.",
    inScope: false,
  },
];

/** Валидированный реестр: падает на старте, если запись противоречит схеме. */
export const SKILL_TRIAGE: readonly SkillTriage[] = z.array(skillTriageSchema).parse(ENTRIES);

export function listSkills(options: { includeOutOfScope?: boolean } = {}): SkillTriage[] {
  const includeOutOfScope = options.includeOutOfScope ?? false;
  return SKILL_TRIAGE.filter((skill) => includeOutOfScope || skill.inScope);
}

export function getSkill(skillId: string): SkillTriage | null {
  return SKILL_TRIAGE.find((skill) => skill.skillId === skillId) ?? null;
}

export function listWave(wave: 1 | 2): SkillTriage[] {
  return listSkills().filter((skill) => skill.wave === wave);
}

export function listByKind(kind: SkillKind): SkillTriage[] {
  return listSkills().filter((skill) => skill.kind === kind);
}

export function skillsByStatus(status: SkillStatus): SkillTriage[] {
  return listSkills().filter((skill) => skill.status === status);
}

/**
 * Зависимости навыка, транзитивно: нужен, чтобы понять, что разблокируется
 * вместе с внешним доступом (например, Wordstat → темы → статьи).
 */
export function dependencyClosure(skillId: string): string[] {
  const seen = new Set<string>();
  const stack = [skillId];
  while (stack.length > 0) {
    const current = stack.pop()!;
    const skill = getSkill(current);
    if (!skill) continue;
    for (const dependency of skill.dependsOn) {
      if (seen.has(dependency)) continue;
      seen.add(dependency);
      stack.push(dependency);
    }
  }
  return [...seen].sort();
}
