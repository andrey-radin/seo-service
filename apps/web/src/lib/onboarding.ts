/**
 * Спека onboarding-checklist: чеклист запуска проекта на странице обзора.
 * Чистая функция — статусы вычисляются из данных проекта, без хранения.
 */

export interface OnboardingInput {
  /** Есть прогон со скорами или находками (аудит выполнялся). */
  hasAudit: boolean;
  /** Всего ключей во всех наборах семантики. */
  keywordCount: number;
  /** Есть записи нейро-метрик (проверки ИИ-движков выполнялись). */
  hasNeuro: boolean;
  /** Есть срезы позиций в monitoring snapshots. */
  hasPositions: boolean;
  /** kind активных/приостановленных расписаний проекта. */
  activeScheduleKinds: readonly string[];
}

export interface OnboardingStep {
  key: string;
  title: string;
  description: string;
  href: string;
  done: boolean;
}

export function buildOnboardingSteps(
  input: OnboardingInput,
  projectId: string,
): OnboardingStep[] {
  const monitoringHref = `/projects/${projectId}/monitoring`;
  const hasSchedule = (kind: string) => input.activeScheduleKinds.includes(kind);
  return [
    {
      key: "audit",
      title: "Технический аудит",
      description: "Краул сайта: ошибки, скорость, мета-теги, структура.",
      href: `/scenarios/full_diagnostics?project=${projectId}`,
      done: input.hasAudit,
    },
    {
      key: "semantics",
      title: "Семантика",
      description: "Собрать ключевые слова и сгруппировать по кластерам.",
      href: `/scenarios/semantics?project=${projectId}`,
      done: input.keywordCount > 0,
    },
    {
      key: "neuro",
      title: "Нейро-видимость",
      description: "Проверить упоминания и цитирования в ответах ИИ.",
      href: `/scenarios/neuro_monitoring?project=${projectId}`,
      done: input.hasNeuro,
    },
    {
      key: "monitoring",
      title: "Мониторинг позиций",
      description: "Снимки позиций и расписание регулярных проверок.",
      href: monitoringHref,
      done: input.hasPositions || hasSchedule("monitoring"),
    },
    {
      key: "digest",
      title: "Еженедельный дайджест",
      description: "Автоматический DOCX-отчёт о дельтах проекта.",
      href: monitoringHref,
      done: hasSchedule("digest_weekly"),
    },
  ];
}
