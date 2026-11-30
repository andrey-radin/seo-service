# Промпты эксперта: ядро от маркеров до контент-плана

Источник: ../materialy/promty-semantika-ekspert.md

Промпты эксперта: ядро от маркеров до контент-плана

Пять промптов из презентации к уроку «Семантика: профессиональный сбор». Это один конвейер:
каждый шаг принимает файлы предыдущего и отдаёт свои. Промпты даются агенту (Claude Code, Codex)
по одному, по порядку — не склеивай их в один запрос.

Отличие от простого сбора: здесь частотность берётся из API, а группировка — по пересечению
реальной выдачи Яндекса, а не «на глаз». Так кластер соответствует одной странице, и статьи
не начинают конкурировать между собой.

#### Что понадобится

- **Yandex Search API v2 (Wordstat)** — частотности. Как получить ключ — отдельный материал
«Как получить Wordstat API».

- **XMLRiver** — съём топ-10 Яндекса по запросам. Платный, оплачивается по объёму.

- Ключи держи в секретах, а не в тексте промпта: в промптах это оговорено отдельной строкой.

#### Карта конвейера

Шаг
Что делает
Что отдаёт

1
Карта спроса: ветки и маркеры
markers.csv

2
Чистка выгрузки Wordstat
cleaned.csv, removed.csv, review.csv, qa_report.txt

3
Частотности по API
wordstat_queries.csv, wordstat_raw/, api_errors.csv

4
Выдача и кластеризация
serp.csv, clusters.csv, review_clusters.csv

5
Проверка и контент-план
content_map.xlsx, cluster_queries.xlsx, review_queue.xlsx

Между шагами 1 и 2 выгружаешь маркеры в Wordstat и забираешь расширения — файл
wordstat-markers.csv. Дальше всё делает агент.

#### Шаг 1. Карта спроса: ветки и маркеры

```
Ты — SEO-аналитик по Рунету. Ниша: «[название ниши]».

Составь карту информационного спроса: 12 тематических веток, в каждой 8–12 коротких
маркерных запросов. Маркер — стартовая фраза для расширения в Wordstat, а не готовая тема
статьи.

Раздели маркеры по интентам: понять, выбрать, сравнить, рассчитать, установить, обслуживать.
Добавь синонимы, сущности, проблемы пользователей, сезонные темы (при наличии) и
минус-слова. Не придумывай частотность и не дублируй формулировки.

Результат выгрузи в markers.csv: branch, marker, intent, synonyms, seasonality,
negative_words. Одна строка = один маркер; кодировка UTF-8.

```

#### Шаг 2. Чистка выгрузки

```
Очисти wordstat-markers.csv с запросами по нише «[название вашей ниши]».

Проверь колонки query, region. Если какой-то колонки нет — остановись и перечисли
недостающие поля.

1. Нормализуй регистр и пробелы; удали только точные дубли.
2. Не объединяй разные формулировки одного намерения.
3. Пометь intent: info / commercial / brand / irrelevant / ambiguous.
4. Удали только brand, явно нерелевантные и запрещённые темы. Коммерческие и спорные запросы
не удаляй.
5. Не придумывай частотность; сохрани query и region.
6. Для каждой удалённой или спорной строки укажи reason.

Верни cleaned.csv, removed.csv, review.csv и qa_report.txt. Исходник не изменяй; кодировка
UTF-8.

```

#### Шаг 3. Частотности через Wordstat API

```
Используй Wordstat API в Yandex Search API v2. API-ключ бери только из секрета; folderId —
из настроек. Не печатай их.

Вход: cleaned.csv: query, region, intent. Если колонок нет — остановись.

1. Через GetRegionsTree найди ID региона Россия и используй его во всех запросах.
2. Для каждого query вызови GetTop: phrase=query, numPhrases=1, regions=[ID России],
devices=[DEVICE_ALL], folderId.
3. base_frequency возьми из totalCount ответа. results и associations не суммируй.
4. Повтори GetTop, но значение phrase буквально оберни в двойные кавычки. totalCount этого
ответа запиши в phrase_frequency.
5. Для 429/503 повтори запрос после указанной паузы. status=ok ставь, только если получены
оба totalCount; иначе frequency=null, status=api_error и причина.
6. Соблюдай текущие квоты API, сохраняй исходный JSON и ошибки отдельно; входные поля не
меняй.

До запуска оцени число вызовов и стоимость. Не продолжай при прогнозе выше 300 ₽ без
подтверждения.

Верни wordstat_queries.csv: query, intent, region, region_id, base_frequency,
phrase_frequency, status, error_reason, collected_at; папку wordstat_raw/ и api_errors.csv.

```

#### Шаг 4. Выдача и кластеризация

```
Возьми wordstat_queries.csv и вызови XMLRiver API. Ключ бери только из секрета.

Проверь колонки: query, intent, region, base_frequency, phrase_frequency, status. В XMLRiver
отправляй только строки status=ok с непустым query. Остальные сразу перенеси в
review_clusters.csv с stage=wordstat и причиной из status/error_reason.

Для каждого допущенного query сними топ-10 Яндекса, регион Россия. Сохрани serp.csv: query,
position, url, domain, region, collected_at. Ошибки XMLRiver не кластеризуй — добавь в
review_clusters.csv с stage=serp.

Сгруппируй запросы по пересечению URL. Стартовая сила — 3 общих URL. Один кластер = одна
страница. Не смешивай info и commercial. primary_query выбирай по интенту и
phrase_frequency.

Верни:
• clusters.csv: cluster_id, query, primary_query, intent, page_type, region, base_frequency,
phrase_frequency;
• serp.csv;
• review_clusters.csv: cluster_id, query, stage, reason.

```

#### Шаг 5. Проверка и контент-план

```
Проведи финальный QA файлов clusters.csv, serp.csv, review_clusters.csv, removed.csv,
review.csv, wordstat_queries.csv и api_errors.csv. Проверь наличие файлов и обязательных
колонок; при ошибке остановись и перечисли проблему.

Проверь:
1. При соединении по query в clusters.csv нет строк с status != ok из wordstat_queries.csv.
2. Для каждого query сохранены intent, base_frequency и phrase_frequency.
3. У каждого кластера единый интент, один тип страницы и достаточное пересечение выдачи.
4. Нет каннибализации; спорные и ошибочные строки попали в review_queue.
5. primary_query выбран по интенту и phrase_frequency.

Предложи H1 и 5–8 блоков статьи. Ничего не удаляй молча.

Верни:
• content_map.xlsx — cluster_id, primary_query, intent, page_type, phrase_frequency, H1,
article_blocks;
• cluster_queries.xlsx — cluster_id, query, base_frequency, phrase_frequency;
• review_queue.xlsx;
• removed_final.csv — stage, reason;
• qa_report.txt.

```

#### Как это ложится на SEO-машину

Машина умеет собирать семантику сама — этот конвейер нужен, когда проект подтвердился и ядро
собирается всерьёз. Результат подменяет её файл семантики: берёшь content_map.xlsx, отдаёшь
агенту и просишь переложить кластеры в план тем машины. Дальше конвейер публикации работает
как обычно.

Три правила, которые ломают ядро чаще всего:

- **Не суммируй частотности** — базовая и фразовая считаются отдельно, иначе цифры завышены
в разы.

- **Один кластер — одна страница.** Смешал информационный и коммерческий интент — получил
страницу, которая не ранжируется ни по одному.

- **Спорное не выбрасывай молча.** Всё, что агент удалил или не смог обработать, лежит в
review_* с причиной: это материал для второго прохода, а не мусор.
