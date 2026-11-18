# Spike: Yandex Cloud триал — Wordstat и Search API

Статус: **нет аккаунта — предварительный план; реализация Wordstat/Search отложена до спайка**

Вопрос ТЗ: §11.2 (Yandex Cloud Search API v2 JSON), §11.10 (Wordstat), §18.10,
«Yandex Cloud триал — Wordstat/Search API» (§23.10/§10 механизм ключей).

## Цель

Зафиксировать реальную процедуру триала Yandex Cloud для Wordstat API и Search API v2:
получение ключей, из чего состоит квота (units), какие методы доступны бесплатно/по триалу.

## Гипотеза (по ТЗ и открытым данным)

- Yandex Cloud: у аккаунта-владельца создаётся каталог (folder), выставляется
  сервисный аккаунт + ключи (API-key или IAM-токен).
- **Search API v2 JSON** — метод JSON (async), POST на
  `https://searchapi.api.cloud.yandex.net/v2/web/searchAsync`, поля запроса/ответа
  (query, page(url, region), серч-результаты с title/link/snippet/urls). Ключ в
  header `Authorization: Api-Key <key>` или IAM.
- **Wordstat API** — синхронный метод `POST /v1/wordstat` (в Cloud-гейт).
- Триал: счёт с грантом на 60 дней; квоты в units (доллары за методы).
  Фактические лимиты — проверить на живом аккаунте.

## Что проверить

1. Создание сервисного аккаунта и назначение прав (`search-api.auditor/admin`, `ai.foundation-models`?).
2. Получение ключа: API-key (простой) vs IAM-токен (короткоживущий). Нам нужен long-lived + ротация.
3. `Search API v2`: батч-лимиты, регионы, троттлинг, стоимость за запрос.
4. `Wordstat`: лемматизация, минус-слова, батч ≤1000, дедуп по лемме (§11.10 spike).
5. Платёжность: триал-грант покрывает тестовую нагрузку? Общая стоимость мониторинга в сутки?

## Артефакты

- `packages/integrations/src/yandex-cloud/` — адаптер поверх порта `SearchProvider/WordstatProvider`
  (перенесённый донорский `wordstat-api.js` в TS).
- Контракты в `packages/shared/src/contracts/` (Zod), маскировка ключей (redact).

## Go/No-Go

- **Go**: есть аккаунт с триал-грантом, Search API v2 JSON отвечает, ключи ротируются,
  квоты позволительны.
- **No-Go**: триал не покрывает нагрузку или в РФ-регионе гейт недоступен →
  вернуться к вопросу владельцу (другой источник/лимиты).

## Владелец должен

- Завести аккаунт Yandex Cloud (триал), создать каталог, выдать ключи и подтвердить
  квоту на тестовый период.
