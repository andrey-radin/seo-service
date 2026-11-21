import { ACCEPTANCE_KINDS, type AcceptanceKind } from "@seo/shared";

/**
 * Тексты согласий (§25). Согласие — письменное: пользователь видит, что именно
 * произойдёт, и подтверждает это отдельно по каждому пункту. Версия фиксируется
 * в `acceptances.version` (ACCEPTANCE_VERSION).
 */

export interface AcceptanceText {
  kind: AcceptanceKind;
  titleRu: string;
  descriptionRu: string;
  /** Пункты, без которых соответствующие инструменты падают в validation. */
  blocksRu: string;
}

const TEXTS: Record<AcceptanceKind, Omit<AcceptanceText, "kind">> = {
  serp_tos: {
    titleRu: "Сбор выдачи через браузер",
    descriptionRu:
      "Выдача собирается вручную в браузере на вашем устройстве. Это может нарушать условия использования поисковых систем; риск блокировки аккаунта и капчи — на владельце.",
    blocksRu: "SERP-инструменты с методом browser",
  },
  wordstat_tos: {
    titleRu: "Wordstat через агент",
    descriptionRu:
      "Частотности запрашиваются в браузере под вашей сессией Яндекс.Вебмастера/Wordstat, а не через платный API.",
    blocksRu: "Сбор Wordstat с источником agent",
  },
  home_ip: {
    titleRu: "Запросы с домашнего IP",
    descriptionRu:
      "Поисковые запросы уходят с вашего домашнего IP. Выдача может быть персонализирована, а IP — засвечен перед поисковиком.",
    blocksRu: "SERP-инструменты с методом browser",
  },
  go_tos: {
    titleRu: "Условия провайдера LLM",
    descriptionRu:
      "Запросы уходят внешнему провайдеру LLM на его условиях. Стоимость вызовов учитывается в кредитах и бюджете провайдера.",
    blocksRu: "Все LLM-инструменты (контент, чат, интерпретация)",
  },
  llm_data_policy: {
    titleRu: "Политика LLM-данных",
    descriptionRu:
      "В LLM отправляются только данные проекта (тексты страниц, находки, позиции, метрики). Секреты, токены и персональные данные не отправляются; кэш ответов хранится в БД.",
    blocksRu: "Все LLM-инструменты (контент, чат, интерпретация)",
  },
  no_external_notifications: {
    titleRu: "Без внешних уведомлений",
    descriptionRu:
      "Уведомления остаются внутри системы (центр уведомлений, SSE). Внешние каналы (email, webhook, push) не подключены.",
    blocksRu: "—",
  },
  neuro_engine_tos: {
    titleRu: "Условия нейро-движков",
    descriptionRu:
      "Запросы к ChatGPT, Perplexity, DeepSeek, Qwen, Яндекс и Google выполняются в браузере под вашими аккаунтами. Ответы сохраняются как evidence нейро-мониторинга.",
    blocksRu: "Нейро-проверка и нейро-мониторинг",
  },
  neuro_shared_account: {
    titleRu: "Общий нейро-аккаунт workspace",
    descriptionRu:
      "Одна сессия движка используется всеми проектами workspace. Все проекты видят историю запросов этого аккаунта у провайдера.",
    blocksRu: "Нейро-проверка с workspace-сессией",
  },
  profile_encryption_risk: {
    titleRu: "Шифрование профиля браузера",
    descriptionRu:
      "Профили с логинами шифруются мастер-ключом. Потеря ключа означает потерю всех сессий и повторный вход вручную.",
    blocksRu: "Сессии браузера",
  },
  autologon_risk: {
    titleRu: "Автологин в сессию",
    descriptionRu:
      "Для восстановления сессии хранится пароль в зашифрованном виде. Компрометация мастер-ключа даёт доступ к аккаунту.",
    blocksRu: "Автовосстановление сессий",
  },
};

export const ACCEPTANCE_TEXTS: AcceptanceText[] = ACCEPTANCE_KINDS.map((kind) => ({
  kind,
  ...TEXTS[kind],
}));
