# Статус: ЧАСТИЧНО РЕАЛИЗОВАНО

Базовый набор a11y-правил уже был в extra-audit; добавлены `a11y_meta_refresh`, `a11y_empty_link`, `a11y_iframe_aria_hidden` (helpers 1.0.35). `aria-hidden-focus` требует детекции фокусируемых элементов — отложено. `a11yScore` — отдельный шаг.

# Спека: статический WCAG-проход в краулере (wcag-static)

## Цель

Базовая проверка доступности на каждой обойдённой странице без браузера и без
внешних сервисов — как у Serpent: статические правила на уже распарсенном HTML.
Usability-сигнал для маркетолога: «страница технически доступна/нет».

## Вход / результат

- Вход: тот же parsed-HTML, что и SEO-экстракторы краулера (один проход, без
  дополнительных запросов).
- Результат: `findings` `ruleId=a11y.*` + агрегат `a11yScore` на страницу и
  сводку по сайту в manifest. Опционально — вклад в расширенный скор.

## Границы

- Только статический анализ: контраст, фокус, ARIA-состояние в рантайме —
  НЕ проверяем (это отдельная фаза через renderJs/axe-core, см. «Не входит»).
- Не дублируем SEO-правила (alt на пустое декоративное фото — это и SEO, и a11y;
  классифицируем как a11y, SEO-правило не дублируем).
- Правила версионируются в rules-manifest.

## Правила (WCAG 2.2, статическая подмножество)

| ruleId | Уровень | Суть |
|---|---|---|
| `a11y.img-alt` | critical | `<img>` без `alt` (кроме `role=presentation`/пустого alt у декоративных — warning) |
| `a11y.input-label` | critical | `<input>`/`<select>`/`<textarea>` без `<label>`/`aria-label`/`aria-labelledby` |
| `a11y.button-name` | critical | `<button>`/`<a>` без доступного имени (иконки без aria-label, пустой текст) |
| `a11y.heading-order` | warning | перескок уровней h1→h3 без h2; несколько h1 |
| `a11y.html-lang` | critical | нет `lang` на `<html>` |
| `a11y.title` | warning | нет/пустой `<title>` (пересечение с SEO — берём a11y-формулировку) |
| `a11y.landmark` | info | нет `<main>`/role=main |
| `a11y.skip-link` | info | нет skip-link (keyboard nav) |
| `a11y.tabindex` | warning | положительный `tabindex` (>0) |
| `a11y.aria-hidden-focus` | critical | `aria-hidden="true"` на фокусируемом элементе |
| `a11y.duplicate-id` | warning | повторяющиеся `id` (ломает aria-labelledby) |
| `a11y.empty-link` | warning | `<a>` без href или `href="#"`/`javascript:` без onclick-анализа |
| `a11y.meta-refresh` | warning | `meta refresh` (WCAG 2.2.1) |
| `a11y.marquee` | info | `<marquee>` (устаревший, WCAG) |

## Дизайн

- `packages/core/src/a11y/rules.ts` — декларативные правила над уже извлечённым
  DOM-фактом (как SEO-правила: функция + severity + help).
- DOM-факт расширяется минимально: список элементов с нужными атрибутами
  (img/input/select/textarea/button/a/h1-h6/html/meta/landmark) — один обход.
- Скор: `a11yScore` = взвешенное покрытие по severity (как SEO-скор, отдельная
  метрика, не смешиваем).
- Фаза 2 (не в этой спеке): axe-core через renderJs — точный контраст/ARIA-state;
  оценить после фазы 1.

## Приёмка

- Юнит-тесты на каждое правило + границы (декоративные img, aria-label варианты).
- e2e quick_audit на фикстуре → `a11y.*` findings + `a11yScore` в manifest.
- `pnpm gates` зелёный.

## Оценка

~1 день: DOM-факт + 14 правил + скор + тесты.
