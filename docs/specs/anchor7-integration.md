# ANCHOR7 в SEO Center

Версия закреплена в [requirements-anchor7.txt](../../tools/requirements-anchor7.txt). Для нового окружения из корня проекта выполните в PowerShell

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r tools\requirements-anchor7.txt
.\.venv\Scripts\python.exe -m anchor7 doctor
```

В Git хранятся требования и планы проверок. Журнал, результаты регрессии и вердикты остаются локальными. После изменения файлов следуйте [порядку приёмки](../AGENT-PROCESS.md).

## Проверки SEO

- `EXP-SEO-001` проверяет ограничение штрафа. Если все десять страниц имеют только `noindex_present`, ожидаются штраф 30 и оценка 70.
- `EXP-SEO-002` проверяет распознавание отдельной директивы `noindex` без учёта регистра. `NOINDEX, follow` даёт одно критическое замечание на страницу. `x-noindex-test`, `noindexing` и `notnoindex` не снижают оценку.

Регрессия требует новых записей текущего запуска. [Smoke-сценарии](../../anchor/smoke.toml) проверяют результаты расчёта без обхода сайта.
