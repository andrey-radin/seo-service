#!/usr/bin/env python3
"""Ежемесячная отправка месячного отчёта — для завода 1.30.x (в 1.31.0 это встроено).

Ставит ОДНУ задачу расписания «report» тем же кодом, каким завод ставит свои задачи
(install/setup_automation.py): launchd на Mac, Планировщик на Windows, строка cron на Linux.
Задача ежедневная, а раз в месяц решает сама команда (`--if-due`): компьютер был выключен
в день отправки — отчёт догонит в течение недели.

    ./venv-python engine/local/month_report/install_report_task.py            # поставить
    ./venv-python engine/local/month_report/install_report_task.py --dry-run  # показать, ничего не меняя
    ./venv-python engine/local/month_report/install_report_task.py --remove   # снять задачу

Windows: venv-python.bat engine\\local\\month_report\\install_report_task.py
После обновления завода до 1.31+ задача продолжит работать (заготовка сама передаёт запуск
встроенному отчёту); переставить на встроенную команду — `install/setup_automation.py
--launchd --tasks report --enable --force` (на Windows — `--windows`).
"""
from __future__ import annotations

import argparse
import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent


def find_root() -> Path:
    for p in [HERE, *HERE.parents]:
        if (p / "install" / "setup_automation.py").exists():
            return p
    raise SystemExit("✗ не нашёл папку завода (install/setup_automation.py) выше " + str(HERE))


def main() -> int:
    ap = argparse.ArgumentParser(description="Задача расписания для месячного отчёта (завод 1.30.x)")
    ap.add_argument("--dry-run", action="store_true", help="показать, что будет поставлено, ничего не менять")
    ap.add_argument("--remove", action="store_true", help="снять задачу с расписания")
    a = ap.parse_args()
    root = find_root()
    sys.path.insert(0, str(root / "install"))
    import automation_state  # noqa: E402
    import setup_automation as sa  # noqa: E402
    win = os.name == "nt"
    label = automation_state.label(root, "report", win)
    if "report" in sa.LAUNCHD_TASKS and not a.remove:
        print("В этой версии завода месячный отчёт встроен — ставлю встроенную задачу.")
        argv = ["--windows" if win else "--launchd" if sys.platform == "darwin" else "--cron", "--tasks", "report"]
        if a.dry_run:
            print("  (dry-run) setup_automation.py " + " ".join(argv + ["--enable", "--force"]))
            return 0
        return subprocess.call([sys.executable, str(root / "install" / "setup_automation.py"), *argv, "--enable", "--force"])
    script = HERE / "month_report.py"
    if not script.exists():
        raise SystemExit(f"✗ нет {script} — сначала разложите файлы заготовки (ЧТО-ДЕЛАТЬ.md)")
    if a.remove:
        if a.dry_run:
            print(f"(dry-run) снял бы задачу {label}")
            return 0
        if sys.platform == "darwin":
            plist = Path.home() / "Library" / "LaunchAgents" / f"{label}.plist"
            automation_state.run(["launchctl", "bootout", f"gui/{os.getuid()}/{label}"])
            if plist.exists():
                plist.unlink()
        elif win:
            automation_state.run(["schtasks", "/Delete", "/TN", label, "/F"])
        else:
            print(f"Уберите из crontab строку с пометкой «seo-factory:{automation_state.site_id(root)}:report».")
        print(f"✓ задача {label} снята")
        return 0
    sa.LAUNCHD_TASKS["report"] = (13, 20, [str(script), "--send", "--if-due"])
    # режим «по включению» (tick) про эту задачу не знает — ставим её саму, ежедневной
    sa.CATCHUP_SCHEDULED = frozenset(set(sa.CATCHUP_SCHEDULED) | {"report"})
    if a.dry_run:
        print(f"(dry-run) поставил бы задачу {label}: каждый день в 13:20 — "
              f"{script.name} --send --if-due (раз в месяц решает сама команда)")
        return 0
    if sys.platform == "darwin":
        rc = sa.setup_launchd(force=True, only={"report"}, enable=True)
    elif win:
        rc = sa.setup_windows(force=True, only={"report"}, enable=True)
    else:
        rc = sa.setup_cron(only={"report"})
        print("↑ строку cron добавьте в crontab (crontab -e) — сам завод crontab не правит.")
    if rc == 0:
        print(f"✓ месячный отчёт: задача {label} стоит — каждый день в 13:20 проверяет, пора ли отправлять")
    return rc


if __name__ == "__main__":
    for _s in (sys.stdout, sys.stderr):      # русская Windows, вывод в трубу: cp1251 падал бы на «✓»
        try:
            _s.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass
    raise SystemExit(main())
