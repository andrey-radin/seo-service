#!/usr/bin/env python3
"""
month_report — месячный отчёт по сайту в PDF (orchestrator.py report, 1.31.0).

Тот же единый вид, что у отчётов абонентам: что вышло за месяц, переходы из поиска по
месяцам (Яндекс красный, Google синий), время на сайте, индекс, места статей в выдаче,
нейроответы, заявки по визитам со входом на статью, семантика и темы следующего месяца,
«Что дальше». Считаются только статьи завода; чего нет в источниках — называем словами.

Запуск (из корня установки):
    orchestrator.py report                      # текущий месяц по вчера → PDF, открыть
    orchestrator.py report --month 2026-10      # конкретный месяц
    orchestrator.py report --no-serp            # быстро: без замера мест в выдаче
    orchestrator.py report --render-only        # пересобрать PDF из снятых цифр (после правок)
    orchestrator.py report --send               # + прислать в Telegram
    orchestrator.py report --send --if-due      # так ходит ежедневная задача расписания:
                                                # раз в месяц, за прошедший месяц
    orchestrator.py report goals                # цели Метрики: какие считать заявками
    orchestrator.py report status               # настройки, последняя отправка, где файлы

Файлы — папка `Отчёты/` в корне установки (обновление завода её не трогает):
    Отчёты/<месяц>/Отчёт <домен> <месяц>.pdf  (+ .html и данные.json — снятые цифры)
    Отчёты/<месяц>/Что-дальше.md               план следующего месяца — правит владелец
    Отчёты/Тексты.yml · Свой-стиль.css · Шаблон.html — свои тексты и вид (по желанию)

Настройки — блок `report:` в site.config.yml (всё необязательно): auto, day, contract_articles,
pace_per_day, offer, lead_goals, micro_goals, niche, rubrics, hide, author, plan_ask, serp.
"""
from __future__ import annotations

import datetime as dt
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

THIS_DIR = Path(__file__).resolve().parent


def _agent_dir() -> Path:
    """engine/seo-agent: модуль живёт в modules/ (пакет 1.31+) или в engine/local/month_report/
    (заготовка для заводов 1.30.x — туда обновление не заходит)."""
    for cand in (THIS_DIR.parent, THIS_DIR.parent.parent / "seo-agent"):
        if (cand / "orchestrator.py").exists() and (cand / "config.py").exists():
            return cand
    return THIS_DIR.parent


AGENT_DIR = _agent_dir()
for _p in (str(AGENT_DIR), str(THIS_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

if THIS_DIR.name == "modules":
    from modules import month_report_render as R  # noqa: E402
    from modules import month_report_sources as S  # noqa: E402
else:                                     # заготовка в engine/local/month_report/
    import month_report_render as R  # noqa: E402
    import month_report_sources as S  # noqa: E402

RUN_CMD = ("./venv-python engine/seo-agent/orchestrator.py report" if THIS_DIR.name == "modules"
           else "./venv-python engine/local/month_report/month_report.py")
OUT_DIR_NAME = "Отчёты"
KIT_DIR = THIS_DIR / "report" if (THIS_DIR / "report").is_dir() else AGENT_DIR / "report"   # примеры правок участника
CATCHUP_DAYS = 7                           # компьютер был выключен в день отправки — догоняем неделю
PLAN_NAME = "Что-дальше.md"
DATA_NAME = "данные.json"


# ───────────────────────── периоды ─────────────────────────

def _add_month(d: dt.date, k: int, day: int) -> dt.date:
    y, m = d.year + (d.month - 1 + k) // 12, (d.month - 1 + k) % 12 + 1
    return dt.date(y, m, min(day, 28) if day > 28 else day)


def send_day(rep: dict) -> int:
    try:
        d = int(rep.get("day") or 1)
    except (TypeError, ValueError):
        d = 1
    return max(1, min(28, d))


def period_of(day: int, when: dt.date) -> tuple[dt.date, dt.date]:
    """Отчётный месяц, в котором лежит дата: с числа `day` до числа `day` следующего месяца, не включая."""
    start = dt.date(when.year, when.month, day)
    if start > when:
        start = _add_month(start, -1, day)
    return start, _add_month(start, 1, day) - dt.timedelta(days=1)


def period_for_month(day: int, month: str) -> tuple[dt.date, dt.date]:
    y, m = (int(x) for x in month.split("-")[:2])
    start = dt.date(y, m, day)
    return start, _add_month(start, 1, day) - dt.timedelta(days=1)


def label(start: dt.date, day: int) -> str:
    return start.strftime("%Y-%m") if day == 1 else start.isoformat()


def month_title(start: dt.date, end: dt.date) -> str:
    if start.day == 1:
        return f"{R.MONTH_NOM[start.month - 1]} {start.year}"
    return f"{start.strftime('%d.%m')}–{end.strftime('%d.%m.%Y')}"


# ───────────────────────── окружение установки ─────────────────────────

def _today(ctx) -> dt.date:
    try:
        import config as cfg  # noqa: PLC0415
        return cfg.site_today()
    except Exception:  # noqa: BLE001
        return dt.date.today()


def out_root(ctx) -> Path:
    return Path(ctx.root) / OUT_DIR_NAME


def _yaml(path: Path) -> dict:
    if not path.exists():
        return {}
    try:
        import yaml  # noqa: PLC0415
        data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        return data if isinstance(data, dict) else {}
    except Exception as e:  # noqa: BLE001 — сломанный файл не роняет отчёт: шаблон по умолчанию
        print(f"⚠ {path.name} не прочитан ({type(e).__name__}: {e}) — тексты по умолчанию", file=sys.stderr)
        return {}


def _read(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except OSError:
        return ""


def ensure_howto(base: Path) -> None:
    """В папке отчётов — памятка «как поправить» (один раз; дальше файл владельца)."""
    p = base / "КАК-ПРАВИТЬ.md"
    if p.exists():
        return
    src = KIT_DIR / "КАК-ПРАВИТЬ.md"
    try:
        base.mkdir(parents=True, exist_ok=True)
        if src.exists():
            shutil.copyfile(src, p)
    except OSError:
        pass


# ───────────────────────── снимок ─────────────────────────

def month_no(first_article: str | None, start: dt.date, day: int) -> int:
    if not first_article:
        return 1
    f_start, _ = period_of(day, dt.date.fromisoformat(first_article))
    return max(1, (start.year - f_start.year) * 12 + start.month - f_start.month + 1)


def collect(ctx, start: dt.date, end: dt.date, upto: dt.date, *, serp: bool = True, serp_limit: int = 0,
            quiet: bool = False) -> dict:
    """Все блоки за период. Источник упал — его блока нет, причина — в errors (словами)."""
    snap = {"schema": "zavod-month-report/1", "domain": ctx.domain, "period": [start.isoformat(), end.isoformat()],
            "upto": upto.isoformat(), "taken": dt.datetime.now().strftime("%Y-%m-%d %H:%M"),
            "per_day": ctx.per_day, "blocks": {}, "errors": {}}
    for name, fn in S.COLLECTORS:
        t0 = time.monotonic()
        try:
            got = fn(ctx, start, upto)
            snap["blocks"].update(got or {})
            if not quiet:
                print(f"  · {S_WORDS.get(name, name)}: " + ("есть" if got else "нет данных") + f" ({time.monotonic() - t0:.0f} с)")
        except S.NoData as err:
            snap["errors"][name] = str(err)
            if not quiet:
                print(f"  · {S_WORDS.get(name, name)}: {err}")
        except Exception as err:  # noqa: BLE001 — один источник упал, остальные снимаем
            snap["errors"][name] = f"не снялось ({type(err).__name__}: {str(err)[:160]})"
            if not quiet:
                print(f"  · {S_WORDS.get(name, name)}: не снялось — {type(err).__name__}: {str(err)[:160]}")
    if serp and ctx.report.get("serp", True) is not False:
        n_q = len(S.serp_queries(ctx, upto, serp_limit))
        try:
            import budget_guard  # noqa: PLC0415
            ok = budget_guard.check("замер выдачи для месячного отчёта", n_q * 2, S.SERP_RUB_PER_CALL,
                                    note="кэш на день: повторный прогон сегодня не платит")
        except ImportError:
            ok = True
        if not ok:
            snap["errors"]["serp"] = "замер выдачи остановлен порогом бюджета (semantics.budget_limit_rub)"
        elif n_q:
            if not quiet:
                print(f"  · позиции и нейроответы: {n_q} {R.plural(n_q, 'запрос', 'запроса', 'запросов')} × 2 поисковика "
                      f"(≈{n_q * 2 * S.SERP_RUB_PER_CALL:.0f} ₽) — это долго, прогресс ниже")

            def progress(done, total, sec):
                if not quiet:
                    left = (total - done) * sec / max(1, done)
                    print(f"    выдача: {done}/{total}, осталось ≈{left / 60:.0f} мин", flush=True)
            try:
                snap["blocks"].update(S.serp(ctx, start, upto, limit=serp_limit, progress=progress) or {})
            except S.NoData as err:
                snap["errors"]["serp"] = str(err)
                if not quiet:
                    print(f"  · позиции: {err}")
            except Exception as err:  # noqa: BLE001
                snap["errors"]["serp"] = f"не снялось ({type(err).__name__}: {str(err)[:160]})"
    else:
        snap["serp_skipped"] = True
    art = snap["blocks"].get("articles") or {}
    snap["month_no"] = month_no(art.get("first"), start, send_day(ctx.report))
    return snap


S_WORDS = {"articles": "статьи", "traffic_monthly": "переходы из поиска", "engagement": "время на сайте",
           "index": "индекс", "leads_articles": "заявки", "semantics": "семантика"}


# ───────────────────────── PDF ─────────────────────────

def browser_candidates(env=None) -> list:
    """Где обычно стоит Chrome / Edge / Chromium: macOS, Windows (Program Files, LocalAppData)."""
    env = os.environ if env is None else env
    cands = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
             "/Applications/Chromium.app/Contents/MacOS/Chromium",
             "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"]
    for base in (env.get("PROGRAMFILES"), env.get("PROGRAMFILES(X86)"), env.get("LOCALAPPDATA"),
                 r"C:\Program Files", r"C:\Program Files (x86)"):
        if base:
            cands += [os.path.join(base, "Google", "Chrome", "Application", "chrome.exe"),
                      os.path.join(base, "Microsoft", "Edge", "Application", "msedge.exe"),
                      os.path.join(base, "Chromium", "Application", "chrome.exe")]
    return cands


def find_browser() -> str | None:
    """Chrome / Edge / Chromium: CHROME_BIN → типовые места macOS и Windows → PATH (Linux и прочее)."""
    env = (os.environ.get("CHROME_BIN") or "").strip()
    if env and Path(env).exists():
        return env
    for c in browser_candidates():
        if Path(c).exists():
            return c
    for name in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "msedge", "chrome"):
        found = shutil.which(name)
        if found:
            return found
    return None


def print_pdf(html_path: Path, pdf_path: Path, timeout: int = 90, browser: str | None = None) -> bool:
    """HTML → PDF headless-браузером. Хром на маке дописывает файл и иногда висит — ждём файл и гасим сами."""
    browser = browser or find_browser()
    if not browser:
        return False
    prof = Path(tempfile.mkdtemp(prefix="zavod-report-chrome-"))
    tmp_pdf = prof / "out.pdf"          # латинский путь: старые сборки Хрома на Windows путались в кириллице
    cmd = [browser, "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
           "--no-pdf-header-footer", "--hide-scrollbars", f"--user-data-dir={prof}", "--virtual-time-budget=8000",
           f"--print-to-pdf={tmp_pdf}", html_path.resolve().as_uri()]
    try:
        if hasattr(os, "geteuid") and os.geteuid() == 0:
            cmd[1:1] = ["--no-sandbox", "--disable-dev-shm-usage"]
    except Exception:  # noqa: BLE001
        pass
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
    try:
        p = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=flags)
    except OSError:
        shutil.rmtree(prof, ignore_errors=True)
        return False
    t0, last = time.time(), -1
    while time.time() - t0 < timeout:
        if tmp_pdf.exists():
            size = tmp_pdf.stat().st_size
            if size > 0 and size == last:
                break
            last = size
        if p.poll() is not None and tmp_pdf.exists():
            break
        time.sleep(1)
    try:
        p.kill()
        p.wait(timeout=10)
    except Exception:  # noqa: BLE001
        pass
    ok = tmp_pdf.exists() and tmp_pdf.stat().st_size > 0
    if ok:
        pdf_path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(tmp_pdf, pdf_path)
    time.sleep(0.5)
    shutil.rmtree(prof, ignore_errors=True)
    return ok


# ───────────────────────── сборка отчёта ─────────────────────────

def paths_for(ctx, start: dt.date) -> dict:
    lab = label(start, send_day(ctx.report))
    d = out_root(ctx) / lab
    stem = f"Отчёт {ctx.domain} {lab}"
    return {"dir": d, "label": lab, "data": d / DATA_NAME, "plan": d / PLAN_NAME,
            "html": d / f"{stem}.html", "pdf": d / f"{stem}.pdf"}


def render(ctx, snap: dict, P: dict) -> tuple[Path, Path | None]:
    base = out_root(ctx)
    ensure_howto(base)
    if not P["plan"].exists():
        try:
            P["plan"].parent.mkdir(parents=True, exist_ok=True)
            P["plan"].write_text(R.draft_plan({**snap, "month": P["label"]}, str(ctx.report.get("plan_ask") or ""), RUN_CMD),
                                 encoding="utf-8")
        except OSError:
            pass
    plan = R.plan_items(_read(P["plan"]))
    texts = _yaml(base / "Тексты.yml")
    tpl = _read(base / "Шаблон.html") or None
    brand = str(ctx.report.get("brand") or ctx.site_name or ctx.domain)
    if brand.strip().lower() in ("мой сайт", "my site"):
        brand = ctx.domain
    html_text = R.render_html(snap, brand=brand, domain=ctx.domain, prefix=ctx.prefix, report=ctx.report, texts=texts,
                              titles=S.titles(ctx), plan=plan, extra_css=_read(base / "Свой-стиль.css"), template=tpl)
    P["html"].parent.mkdir(parents=True, exist_ok=True)
    P["html"].write_text(html_text, encoding="utf-8")
    ok = print_pdf(P["html"], P["pdf"])
    return P["html"], (P["pdf"] if ok else None)


def build(ctx, start: dt.date, end: dt.date, *, serp: bool = True, serp_limit: int = 0, render_only: bool = False,
          quiet: bool = False) -> tuple[dict, Path, Path | None]:
    P = paths_for(ctx, start)
    if render_only:
        if not P["data"].exists():
            raise SystemExit(f"✗ цифр за {P['label']} ещё нет — сначала соберите отчёт: {RUN_CMD} --month {start.strftime('%Y-%m')}")
        snap = json.loads(P["data"].read_text(encoding="utf-8"))
    else:
        upto = min(end, _today(ctx) - dt.timedelta(days=1))
        if upto < start:
            raise SystemExit(f"✗ месяц {P['label']} ещё не начался — отчитываться не за что")
        if not quiet:
            print(f"Отчёт {ctx.domain} за {month_title(start, end)} (по {upto.strftime('%d.%m')}):")
        snap = collect(ctx, start, end, upto, serp=serp, serp_limit=serp_limit, quiet=quiet)
        if not serp and P["data"].exists():
            # быстрый отчёт без замера выдачи — места статей берём из прошлого замера этого месяца
            try:
                old = json.loads(P["data"].read_text(encoding="utf-8")).get("blocks") or {}
                for k in ("positions", "geo"):
                    if old.get(k):
                        snap["blocks"][k] = old[k]
            except (OSError, ValueError):
                pass
        if snap.get("serp_skipped") and not snap["blocks"].get("positions"):
            snap["errors"]["serp"] = "места статей в выдаче и нейроответы в этот раз не проверяли (быстрый отчёт)"
        P["dir"].mkdir(parents=True, exist_ok=True)
        P["data"].write_text(json.dumps(snap, ensure_ascii=False, indent=1), encoding="utf-8")
    hp, pp = render(ctx, snap, P)
    return snap, hp, pp


# ───────────────────────── Telegram ─────────────────────────

def telegram_ready(ctx) -> bool:
    return bool(ctx.key("TELEGRAM_BOT_TOKEN") and ctx.key("TELEGRAM_CHAT_ID"))


def summary_text(ctx, snap: dict, start: dt.date, end: dt.date, pdf: Path | None) -> str:
    B = snap.get("blocks") or {}
    lines = [f"📊 Отчёт по сайту за {month_title(start, end)}"]
    art = B.get("articles") or {}
    if art:
        lines.append(f"• статей вышло: {art.get('count', 0)} (всего наших — {art.get('total', 0)})")
    tm = (B.get("traffic_monthly") or {}).get("months") or []
    if tm:
        m = tm[-1]
        lines.append(f"• переходы из поиска на статьи, {m['label']}: {m['yandex'] + m['google']} "
                     f"(Яндекс {m['yandex']}, Google {m['google']})")
    ix = B.get("index") or {}
    if ix:
        g, y = (ix.get("google") or {}).get("in"), (ix.get("yandex") or {}).get("in")
        bits = ([f"Google {g} из {ix.get('published')}"] if g is not None else []) + \
               ([f"Яндекс {y} из {ix.get('published')}"] if y is not None else [])
        if bits:
            lines.append("• в индексе: " + ", ".join(bits))
    pos = (B.get("positions") or {}).get("rows") or []
    if pos:
        y10 = sum(1 for r in pos if r.get("pos") and r["pos"] <= 10)
        g10 = sum(1 for r in pos if r.get("google") and r["google"] <= 10)
        lines.append(f"• в топ-10 по главному запросу: Яндекс {y10}, Google {g10}")
    la = B.get("leads_articles") or {}
    if la:
        lines.append(f"• заявок из визитов со входом на статью: {la.get('count', 0)}")
    miss = [R.MISSING_WORDS.get(k, k) for k in (snap.get("errors") or {})]
    if miss:
        lines.append("• не сняты: " + ", ".join(miss) + " — причины в конце отчёта")
    lines.append("")
    lines.append("PDF — файлом ниже." if pdf else "PDF не напечатался (нет Chrome или Edge) — ниже HTML: откройте в браузере "
                                                  "и сохраните в PDF.")
    lines.append("Поправить тексты или план — скажите агенту «поправь отчёт».")
    return "\n".join(lines)


def send(ctx, snap: dict, start: dt.date, end: dt.date, html_path: Path, pdf: Path | None, sender=None) -> dict:
    if sender is None:
        from notifiers import telegram as sender  # noqa: PLC0415
    cap = summary_text(ctx, snap, start, end, pdf)
    if pdf:
        try:
            res = sender.send_document(pdf, caption=cap, filename=pdf.name, mime="application/pdf")
        except TypeError:          # завод 1.30.x: send_document ещё без mime — шлём сами тем же ботом
            res = _send_pdf_compat(pdf, cap)
    else:
        res = sender.send_document(html_path, caption=cap, filename=html_path.name)
    return res or {}


def _send_pdf_compat(pdf: Path, caption: str) -> dict:
    """PDF в Telegram для заводов, где notifiers.telegram.send_document не знает `mime` (до 1.31.0)."""
    try:
        import requests  # noqa: PLC0415
        from notifiers import telegram as tg  # noqa: PLC0415
        token, chat_id = tg._credentials()  # noqa: SLF001
        cap = tg._with_site_prefix(caption)[:1023]  # noqa: SLF001
        r = requests.post(tg.api_url(token, "sendDocument"),
                          data={"chat_id": chat_id, "caption": cap, **tg.thread_payload()},
                          files={"document": (pdf.name, pdf.read_bytes(), "application/pdf")}, timeout=120)
        ok = r.status_code == 200 and (r.json() or {}).get("ok") is True
        return {"ok": ok} if ok else {"ok": False, "error": tg.mask_token(f"HTTP {r.status_code}: {r.text[:200]}")}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": f"{type(e).__name__}: {str(e)[:200]}"}


# ───────────────────────── состояние ежемесячной отправки ─────────────────────────

def state_path(ctx) -> Path:
    return (ctx.data_dir or AGENT_DIR / "data" / "report") / "state.json"


def load_state(ctx) -> dict:
    try:
        st = json.loads(state_path(ctx).read_text(encoding="utf-8"))
        return st if isinstance(st, dict) else {}
    except (OSError, ValueError):
        return {}


def save_state(ctx, st: dict) -> None:
    p = state_path(ctx)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + ".tmp")
    tmp.write_text(json.dumps(st, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, p)


def auto_enabled(ctx) -> bool:
    v = ctx.report.get("auto", True)
    return not (v is False or str(v).strip().lower() in ("false", "off", "no", "0"))


def due(ctx, today: dt.date, st: dict) -> tuple[dt.date, dt.date] | None:
    """Прошедший отчётный месяц, если его отчёт ещё не делали и неделя на догон не вышла."""
    day = send_day(ctx.report)
    cur_start, _ = period_of(day, today)
    last_start = _add_month(cur_start, -1, day)
    lab = label(last_start, day)
    if lab in (st.get("done") or {}):
        return None
    catch = int(ctx.report.get("catchup_days") or CATCHUP_DAYS)
    if (today - cur_start).days >= catch:
        return None
    return last_start, cur_start - dt.timedelta(days=1)


def status_line(ctx=None) -> str:
    """Одна строка для checkup / командного центра: включено ли и как прошла последняя отправка."""
    try:
        ctx = ctx or S.ctx_from_config()
    except (Exception, SystemExit):  # noqa: BLE001
        return ""
    if not auto_enabled(ctx):
        return "месячный отчёт: автоотправка выключена (report.auto: false)"
    st = load_state(ctx)
    done = st.get("done") or {}
    if not done:
        return f"месячный отчёт: придёт {send_day(ctx.report)}-го числа" + ("" if telegram_ready(ctx) else
                                                                           " — Telegram не настроен, сохранится файлом в Отчёты/")
    lab = sorted(done)[-1]
    r = done[lab]
    word = {"sent": "отправлен в Telegram", "saved": "сохранён файлом (Telegram не настроен)",
            "undelivered": "сохранён файлом — в Telegram не ушёл", "skipped": "пропущен"}.get(r.get("status"), r.get("status"))
    return f"месячный отчёт за {lab}: {word} {r.get('at', '')[:10]}" + (f" — {r['why']}" if r.get("why") else "")


def run_scheduled(ctx, *, dry_run: bool = False) -> int:
    """Ежедневная задача: раз в месяц собрать отчёт за прошедший месяц и прислать в Telegram."""
    if not auto_enabled(ctx):
        print("Месячный отчёт: автоотправка выключена (report.auto: false).")
        return 0
    today = _today(ctx)
    st = load_state(ctx)
    per = due(ctx, today, st)
    if not per:
        print("Месячный отчёт: сегодня отправлять нечего — " + (status_line(ctx) or "ещё не время"))
        return 0
    start, end = per
    lab = label(start, send_day(ctx.report))
    arts = [a for a in S.factory_articles(ctx, end) if a["date"] >= start.isoformat()]
    if not arts:
        print(f"Месячный отчёт за {lab}: статей за месяц нет — пропускаю.")
        if not dry_run:
            st.setdefault("done", {})[lab] = {"status": "skipped", "why": "за месяц не вышло ни одной статьи",
                                              "at": dt.datetime.now().isoformat(timespec="minutes")}
            save_state(ctx, st)
        return 0
    if dry_run:
        print(f"Месячный отчёт за {lab}: собрал бы сейчас (статей за месяц: {len(arts)}).")
        return 0
    snap, hp, pp = build(ctx, start, end, serp=ctx.report.get("serp", True) is not False,
                         serp_limit=int(ctx.report.get("serp_limit") or 0))
    rec = {"at": dt.datetime.now().isoformat(timespec="minutes"), "pdf": str(pp or ""), "html": str(hp)}
    if telegram_ready(ctx):
        res = send(ctx, snap, start, end, hp, pp)
        rec["status"] = "sent" if res.get("ok") else "undelivered"
        if not res.get("ok"):
            rec["why"] = str(res.get("error") or "Telegram не принял файл")[:200]
    else:
        rec["status"] = "saved"
        rec["why"] = "TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID не заданы в .env"
    st.setdefault("done", {})[lab] = rec
    save_state(ctx, st)
    line = status_line(ctx)
    print(f"{line[:1].upper() + line[1:]}\n  PDF: {pp or '— не напечатался (нет Chrome/Edge), есть HTML'}\n  HTML: {hp}")
    return 0


# ───────────────────────── действия человека ─────────────────────────

def cmd_goals(ctx) -> int:
    try:
        goals = S.metrika_goals(ctx)
    except S.NoData as e:
        print(f"✗ {e}")
        return 1
    if not goals:
        print("В счётчике нет целей. Заявки в отчёте посчитать не из чего — заведите цели в Метрике "
              "(отправка формы, клик по телефону, мессенджер).")
        return 0
    leads, micro = S.suggest_goals(goals)
    print(f"Цели счётчика {ctx.counter}:")
    for g in goals:
        mark = "заявка" if g["id"] in leads else "шаг к покупке" if g["id"] in micro else "—"
        print(f"  {g['id']:>12}  {g['name']}  [{mark}]")
    print("\nСтрока для site.config.yml (сверьте: заявка — то, что человек сделал, чтобы связаться или купить;"
          "\nшаг к покупке — переход в карточку, корзина, оформление):\n")
    print("report:")
    print("  lead_goals: {" + ", ".join(f'"{k}": "{v}"' for k, v in leads.items()) + "}")
    print("  micro_goals: {" + ", ".join(f'"{k}": "{v}"' for k, v in micro.items()) + "}")
    current = ctx.report.get("lead_goals")
    print("\nСейчас в конфиге: " + (json.dumps(current, ensure_ascii=False) if current else
                                    "целей нет — отчёт берёт подсказку выше по названиям целей"))
    return 0


def cmd_status(ctx) -> int:
    day = send_day(ctx.report)
    print(f"Месячный отчёт по {ctx.domain}")
    print(f"  автоотправка: {'включена' if auto_enabled(ctx) else 'выключена'} — {day}-го числа, за прошедший месяц"
          + ("" if day == 1 else f" (месяц отчёта — с {day}-го по {day - 1}-е)"))
    print(f"  Telegram: {'настроен' if telegram_ready(ctx) else 'не настроен — отчёт сохраняется файлом'}")
    print(f"  {status_line(ctx)}")
    b = find_browser()
    print(f"  PDF: {'печатает ' + Path(b).name if b else 'нет Chrome/Edge — будет только HTML'}")
    print(f"  файлы: {out_root(ctx)}")
    print("  выдача: " + ("XMLRiver подключён" if S.serp_creds(ctx) else "нет ключа XMLRiver — без мест статей и нейроответов"))
    print("  Метрика: " + (f"счётчик {ctx.counter}" if ctx.counter and ctx.key("YANDEX_METRIKA_TOKEN") else
                           "не подключена — без трафика, времени на сайте и заявок"))
    return 0


def cli(actions: list[str], *, month: str | None = None, no_serp: bool = False, send_tg: bool = False,
        if_due: bool = False, render_only: bool = False, dry_run: bool = False, open_file: bool = True,
        serp_limit: int = 0) -> int:
    ctx = S.ctx_from_config()
    act = (actions or [""])[0].lower()
    if act == "goals":
        return cmd_goals(ctx)
    if act == "status":
        return cmd_status(ctx)
    if act:
        raise SystemExit(f"✗ не знаю действия «{act}». Есть: report, report goals, report status")
    if if_due:
        return run_scheduled(ctx, dry_run=dry_run)
    day = send_day(ctx.report)
    today = _today(ctx)
    if month:
        try:
            start, end = period_for_month(day, month)
        except (ValueError, TypeError):
            raise SystemExit("✗ --month — в виде ГГГГ-ММ, например 2026-10")
    else:
        start, end = period_of(day, today)
        if start >= today:          # первый день месяца — отчёт за прошедший
            start, end = period_of(day, today - dt.timedelta(days=1))
    if not render_only and not S.factory_articles(ctx):
        raise SystemExit("✗ в журнале публикаций нет ни одной статьи — отчитываться пока не о чем")
    snap, hp, pp = build(ctx, start, end, serp=not no_serp, serp_limit=serp_limit, render_only=render_only)
    print(f"\nPDF:  {pp or '— не напечатался: нет Chrome/Edge (CHROME_BIN в .env) — откройте HTML и сохраните в PDF'}")
    print(f"HTML: {hp}")
    print(f"План «Что дальше» — {paths_for(ctx, start)['plan']} (поправьте и пересоберите: {RUN_CMD} --month "
          f"{start.strftime('%Y-%m')} --render-only)")
    if snap.get("errors"):
        print("Не снято: " + "; ".join(f"{R.MISSING_WORDS.get(k, k)} — {v}" for k, v in snap["errors"].items()))
    if (snap.get("blocks") or {}).get("leads_articles", {}).get("auto_goals"):
        print(f"Заявки посчитаны по целям Метрики, подобранным по названиям — сверьте: {RUN_CMD} goals")
    if send_tg and not dry_run:
        if not telegram_ready(ctx):
            print("Telegram не настроен (TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID в .env) — отчёт только файлом.")
        else:
            res = send(ctx, snap, start, end, hp, pp)
            print("Telegram: " + ("отправлено" if res.get("ok") else f"не доставлено — {res.get('error')}"))
    if open_file and not send_tg:
        try:
            import webbrowser  # noqa: PLC0415
            webbrowser.open((pp or hp).resolve().as_uri())
        except Exception:  # noqa: BLE001
            pass
    return 0


if __name__ == "__main__":
    if THIS_DIR.name != "modules" and (AGENT_DIR / "modules" / "month_report.py").exists():
        # завод обновился до 1.31+: заготовка из engine/local уступает отчёту пакета (он новее)
        sys.exit(subprocess.call([sys.executable, str(AGENT_DIR / "modules" / "month_report.py"), *sys.argv[1:]]))
    try:   # прямой запуск (заготовка, агент в трубе): на русской Windows вывод в cp1251 падал бы на «✓/₽»
        import platform_compat
        platform_compat.force_utf8_output()
    except Exception:  # noqa: BLE001
        pass
    import argparse
    ap = argparse.ArgumentParser(description="Месячный отчёт по сайту в PDF")
    ap.add_argument("actions", nargs="*")
    ap.add_argument("--month")
    ap.add_argument("--no-serp", action="store_true")
    ap.add_argument("--send", action="store_true")
    ap.add_argument("--if-due", action="store_true")
    ap.add_argument("--render-only", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--no-open", action="store_true")
    ap.add_argument("--serp-limit", type=int, default=0)
    a = ap.parse_args()
    sys.exit(cli(a.actions, month=a.month, no_serp=a.no_serp, send_tg=a.send, if_due=a.if_due,
                 render_only=a.render_only, dry_run=a.dry_run, open_file=not a.no_open, serp_limit=a.serp_limit))
