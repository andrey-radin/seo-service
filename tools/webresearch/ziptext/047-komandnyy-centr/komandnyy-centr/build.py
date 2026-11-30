#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Командный центр SEO-заводов — сборщик данных и страницы.

Один экран на все сайты с SEO-заводом: работает ли завод, сколько статей вышло
за неделю против плана, на сколько дней хватит очереди, что сломалось за трое
суток, сколько людей пришло из поиска, сколько статей завода в индексе Яндекса и
Google и сколько заявок. Всё рядами по дням за 30 дней — видна динамика, а не срез.

Это та же сборка, на которой Костя Васин ведёт свои сайты, только без его
серверов: всё, что можно, сборщик узнаёт у самой установки завода —
site.config.yml, .env, расписание задач, журналы, очередь.

Запуск (Windows: вместо python3 пиши py -3):
  python3 build.py              собрать данные и страницу «Командный-центр.html»
  python3 build.py --find       найти установки завода на этом компьютере
                                и показать, что вписать в sites.py
  python3 build.py --demo       страница на демо-данных — посмотреть, как выглядит
  python3 build.py --no-api     без Метрики, Вебмастера и SSH: быстро, для проверки
  python3 build.py blog1 blog2  пересобрать только эти сайты (ключи из sites.py)

Главное правило: источника нет — блок пишет «не подключено» и почему. Ноль вместо
отсутствующих данных запрещён: ноль выглядит как факт и врёт молча.

Откуда что берётся:
  статус   — включена ли задача публикации завода (launchd / Планировщик / cron);
             задач на этом компьютере нет — по факту публикаций за 3 дня
  версия   — файл VERSION установки против свежей версии пакета
  выпуск   — даты статей в папке сайта (site.config.yml → stack.repo_path/content_dir)
  очередь  — готовые статьи в очереди завода и свободные темы в бэклоге
  сбои     — коды выхода задач завода и строки-ошибки их журналов за 72 часа
  трафик   — Яндекс.Метрика, визиты из поиска по Яндексу и Google отдельно
             (нет счётчика — клики из Яндекса по Вебмастеру)
  индекс   — круг «из всех статей завода сколько в индексе»: статьи — журнал завода
             (topics_used.csv), Яндекс — Вебмастер, Google — Search Console (проверка
             каждой статьи, с кэшем, за несколько сборок). Журнала нет — сколько страниц
             сайта в индексе Яндекса по истории Вебмастера
  заявки   — где они у тебя лежат (описывается в sites.py; по умолчанию не считаются)
"""
from __future__ import annotations

import csv
import datetime as dt
import glob
import hashlib
import importlib.util
import json
import os
import pathlib
import plistlib
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

OUT_JSON = os.path.join(HERE, "data", "fleet.json")
OUT_HTML = os.path.join(HERE, "Командный-центр.html")
TEMPLATE = os.path.join(HERE, "template.html")
DEMO_JSON = os.path.join(HERE, "demo", "fleet.json")
ACK_JSON = os.path.join(HERE, "ack.json")
LATEST_URL = "https://vasinki.ru/tseh/zavod-version.json"   # свежая версия пакета завода

DAYS = 30            # окно графиков
FETCH_DAYS = 60      # тянем вдвое больше — для сравнения с прошлыми 30 днями
ERROR_WINDOW_H = 72  # ошибки старше трёх суток на витрину не попадают
PUBLISH_TASKS = ("publish", "fill")   # задачи завода, по которым видно «работает / пауза»
LOG_TASKS = ("fill", "publish", "verify", "covers")   # их журналы смотрим на ошибки
LAUNCH_AGENTS = os.path.expanduser("~/Library/LaunchAgents")
IS_MAC, IS_WIN = sys.platform == "darwin", sys.platform == "win32"
TZ = dt.datetime.now().astimezone().tzinfo   # часовой пояс этого компьютера

# Windows-консоль по умолчанию не в UTF-8: кириллица и знаки в выводе падали бы
for _s in (sys.stdout, sys.stderr):
    try:
        _s.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass

try:
    with open(ACK_JSON, encoding="utf-8") as _f:
        ACK = {k: v for k, v in json.load(_f).items() if not k.startswith("_")}
except (OSError, ValueError):
    ACK = {}


def _x(path):
    return os.path.expanduser(os.path.expandvars(path)) if path else path


def _none(note):
    return {"source": "none", "note": note}


def today():
    return dt.datetime.now(TZ).date()


def now_iso():
    return dt.datetime.now(TZ).isoformat(timespec="minutes")


def day_list(end, n):
    return [(end - dt.timedelta(days=n - 1 - i)).isoformat() for i in range(n)]


def _shift(days, n):
    base = dt.date.fromisoformat(days[0])
    return [(base + dt.timedelta(days=n + i)).isoformat() for i in range(len(days))]


_DATE_RE = re.compile(r"(\d{4}-\d{2}-\d{2})")


def _as_date(v):
    if v is None:
        return None
    if isinstance(v, (dt.date, dt.datetime)):
        return (v.date() if isinstance(v, dt.datetime) else v).isoformat()
    m = _DATE_RE.search(str(v))
    return m.group(1) if m else None


def _as_date_local(v):
    """ISO-время с зоной → дата по местному времени (UTC сдвигает поздние статьи на день)."""
    if not v:
        return None
    s = str(v)
    if "T" in s:
        try:
            t = dt.datetime.fromisoformat(s.replace("Z", "+00:00"))
            if t.tzinfo is not None:
                return t.astimezone(TZ).date().isoformat()
        except ValueError:
            pass
    return _as_date(s)


# ─── настройки установки: .env и site.config.yml ────────────────────────────
def read_env(path):
    out = {}
    try:
        with open(_x(path), encoding="utf-8-sig") as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                k = k.strip()
                if k.startswith("export "):
                    k = k[7:].strip()
                v = v.strip()
                if v[:1] in "\"'" and v[-1:] == v[:1] and len(v) > 1:
                    v = v[1:-1]
                elif " #" in v:
                    v = v.split(" #", 1)[0].strip()
                out[k] = v
    except OSError:
        pass
    return out


CENTER_ENV = read_env(os.path.join(HERE, ".env"))


def tok(cfg, *names):
    """Ключ сайта: .env его установки → .env командного центра → окружение."""
    for src in (cfg.get("_env") or {}, CENTER_ENV, os.environ):
        for n in names:
            v = (src.get(n) or "").strip()
            if v:
                return v
    return None


def _yaml_scalar(raw):
    raw = raw.strip()
    if not raw:
        return ""
    if raw[0] in "\"'":
        q = raw[0]
        end = raw.find(q, 1)
        return raw[1:end] if end > 0 else raw[1:]
    if raw.startswith("["):
        body = raw[1:raw.find("]")] if "]" in raw else raw[1:]
        items = re.findall(r'"([^"]*)"|\'([^\']*)\'|([^,\s][^,]*)', body)
        return [next(x for x in it if x).strip() for it in items if any(it)]
    return raw.split(" #", 1)[0].strip()


def read_site_config(path):
    """site.config.yml → {"site.domain": "...", "stack.repo_path": "...", ...}.
    Свой мини-разбор вместо PyYAML: сборщику не нужны зависимости, а ключи простые."""
    out = {}
    try:
        with open(_x(path), encoding="utf-8-sig") as f:
            lines = f.read().splitlines()
    except OSError:
        return out
    stack = []   # (отступ, ключ)
    for ln in lines:
        if not ln.strip() or ln.lstrip().startswith("#") or ln.lstrip().startswith("- "):
            continue
        m = re.match(r"^(\s*)([A-Za-z0-9_\-]+)\s*:(.*)$", ln)
        if not m:
            continue
        ind, key, rest = len(m.group(1)), m.group(2), m.group(3)
        while stack and stack[-1][0] >= ind:
            stack.pop()
        path_ = ".".join([k for _, k in stack] + [key])
        val = rest.split(" #", 1)[0] if not rest.strip()[:1] in "\"'[" else rest
        if val.strip():
            out[path_] = _yaml_scalar(val)
        else:
            stack.append((ind, key))
    return out


def read_frontmatter(path):
    """YAML-шапка статьи → dict. Нужны только плоские поля (date, draft)."""
    try:
        with open(path, encoding="utf-8-sig", errors="replace") as f:
            head = f.read(8000)
    except OSError:
        return {}
    if not head.startswith("---"):
        return {}
    out = {}
    for ln in head.splitlines()[1:]:
        if ln.strip() == "---":
            break
        m = re.match(r"^([A-Za-z0-9_\-]+)\s*:(.*)$", ln)
        if m:
            out[m.group(1)] = _yaml_scalar(m.group(2))
    return out


def plan_from_config(path):
    v = read_site_config(path).get("content_factory.articles_per_day")
    try:
        p = float(v)
    except (TypeError, ValueError):
        return None
    return int(p) if p.is_integer() else p


# ─── автозаполнение сайта из его установки ──────────────────────────────────
PLACEHOLDER_NAMES = {"", "мой сайт", "my site"}


def autofill(cfg, idx):
    """Строка sites.py → полное описание сайта. Всё, чего нет в строке, берём у завода."""
    cfg = dict(cfg)
    conf, root = {}, None
    if cfg.get("factory"):
        root = os.path.abspath(_x(cfg["factory"]))
        cfg["_root"] = root
        conf = read_site_config(os.path.join(root, "site.config.yml"))
        cfg["_env"] = read_env(os.path.join(root, ".env"))
        cfg.setdefault("plan_cfg", os.path.join(root, "site.config.yml"))
    domain = (cfg.get("domain") or conf.get("site.domain") or "").strip().strip("/")
    domain = re.sub(r"^https?://", "", domain)
    cfg["domain"] = domain
    base = (conf.get("site.base_url") or "").rstrip("/")
    cfg.setdefault("url", (base + "/") if base.startswith("http") else ("https://%s/" % domain if domain else ""))
    name = cfg.get("name") or conf.get("site.name") or ""
    if name.strip().lower() in PLACEHOLDER_NAMES:
        name = ""
    cfg["name"] = name or domain or ("Сайт %d" % idx)
    if not cfg.get("key"):
        cfg["key"] = re.sub(r"[^a-z0-9]+", "-", (domain or "site%d" % idx).lower()).strip("-")
    if "rank" not in cfg:
        cfg["rank"] = None if cfg.get("background") else idx
    if cfg.get("plan") is None and cfg.get("plan_cfg"):
        cfg["plan"] = plan_from_config(cfg["plan_cfg"]) or 0
    if not cfg.get("metrika"):
        cfg["metrika"] = (str(conf.get("metrika.counter") or "").strip()
                          or (cfg.get("_env") or {}).get("YANDEX_METRIKA_COUNTER", "").strip() or None)
    if "yw" not in cfg:
        cfg["yw"] = domain or None
    if root:
        cf = os.path.join(root, "engine", "content-factory")
        fmt = str(conf.get("stack.content_format") or "mdx").lower()
        if "pubs" not in cfg:
            cfg["pubs"] = default_pubs(root, conf, fmt, base)
        if "queue" not in cfg:
            exts = [".md", ".mdx"] + ([".json"] if fmt == "json" else [])
            cfg["queue"] = {"kind": "dir", "globs": [os.path.join(cf, "queue", "blog", "*")], "exts": exts}
        if "backlog" not in cfg:
            cfg["backlog"] = {"kind": "csv_minus_used",
                              "path": os.path.join(cf, "data", "topics_backlog.csv"),
                              "used": os.path.join(cf, "data", "topics_used.csv")}
        logs_dir = os.path.join(root, "engine", "seo-agent", "data", "logs")
        cfg["logs"] = [os.path.join(logs_dir, t + ".log") for t in LOG_TASKS] + list(cfg.get("logs") or [])
        panel = os.path.join(root, "Панель.html")   # панель одного сайта из урока 3.1
        if "panel" not in cfg and os.path.exists(panel):
            cfg["panel"] = pathlib.Path(panel).as_uri()
    return cfg


def default_pubs(root, conf, fmt, base):
    """Откуда брать даты публикаций, если в sites.py не сказано: по формату сайта."""
    repo = conf.get("stack.repo_path") or "."
    repo = repo if os.path.isabs(_x(repo)) else os.path.normpath(os.path.join(root, repo))
    dirs = conf.get("stack.content_dirs") or []
    if not isinstance(dirs, list) or not dirs:
        dirs = [conf.get("stack.content_dir") or "content/blog"]
    if fmt in ("md", "mdx"):
        globs = []
        for d in dirs:
            full = os.path.join(repo, d)
            globs += [os.path.join(full, "*.md"), os.path.join(full, "*.mdx")]
        if any(glob.glob(g) for g in globs):
            return {"kind": "frontmatter", "globs": globs}
    if fmt == "json":
        globs = [os.path.join(repo, d, "*.json") for d in dirs]
        if any(glob.glob(g) for g in globs):
            return {"kind": "json_files", "globs": globs}
    if fmt == "wp-api" and base.startswith("http"):
        return {"kind": "wordpress", "url": base}
    if fmt == "payload-api" and base.startswith("http"):
        return {"kind": "http_json", "list_key": "docs", "fields": ["publishedAt"],
                "url": base + "/api/posts?limit=0&depth=0&select%5BpublishedAt%5D=true"}
    # сайта рядом нет (source: github / remote) — хотя бы журнал выпуска самого завода
    return {"kind": "ledger", "dir": os.path.join(root, "engine", "content-factory", "data", "ledger")}


# ─── задачи завода: launchd / Планировщик Windows / cron ────────────────────
_AUTOMATION = {}


def automation(root):
    """Состояние задач установки — её же модулем install/automation_state.py.
    Он знает все три системы и отличает свои задачи от чужих. Нет модуля
    (старая версия пакета) — None, и статус решается по публикациям."""
    if root in _AUTOMATION:
        return _AUTOMATION[root]
    res = None
    path = os.path.join(root, "install", "automation_state.py")
    if os.path.exists(path):
        try:
            name = "automation_state_" + hashlib.md5(root.encode()).hexdigest()[:8]
            spec = importlib.util.spec_from_file_location(name, path)
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            res = (mod.inspect(pathlib.Path(root)), mod)
        except Exception as e:  # noqa: BLE001 — чужой модуль не должен ронять сборку
            print("   (статус задач не прочитался: %s)" % type(e).__name__)
            res = None
    _AUTOMATION[root] = res
    return res


_LAUNCHCTL = None


def launchctl_table():
    """{метка: (pid|None, последний код выхода)} для загруженных задач launchd."""
    global _LAUNCHCTL
    if _LAUNCHCTL is not None:
        return _LAUNCHCTL
    out = {}
    if IS_MAC:
        try:
            res = subprocess.run(["launchctl", "list"], capture_output=True, text=True, timeout=15)
            for line in res.stdout.splitlines()[1:]:
                parts = line.split("\t")
                if len(parts) != 3:
                    continue
                pid, code, label = parts
                try:
                    code = int(code)
                except ValueError:
                    code = None
                out[label] = (None if pid == "-" else pid, code)
        except Exception:  # noqa: BLE001
            pass
    _LAUNCHCTL = out
    return out


def _fmt_calendar(cal, interval):
    if interval:
        mins = int(interval) // 60
        return "каждые %d мин" % mins if mins < 120 else "каждые %d ч" % (mins // 60)
    if not cal:
        return None
    items = cal if isinstance(cal, list) else [cal]
    times = []
    for it in items:
        h, m = it.get("Hour"), it.get("Minute", 0)
        if h is None:
            continue
        wd = it.get("Weekday")
        t = "%02d:%02d" % (h, m)
        if wd is not None:
            t = ["вс", "пн", "вт", "ср", "чт", "пт", "сб", "вс"][int(wd) % 8] + " " + t
        if t not in times:
            times.append(t)
    return ", ".join(times) if times else None


def plist_info(path=None, label=None):
    """Расписание и журналы задачи launchd из её plist."""
    cands = [path] if path else []
    if label:
        cands.append(os.path.join(LAUNCH_AGENTS, label + ".plist"))
    for p in cands:
        try:
            with open(p, "rb") as f:
                d = plistlib.load(f)
        except Exception:  # noqa: BLE001
            continue
        return {"logs": [d.get("StandardOutPath"), d.get("StandardErrorPath")],
                "when": _fmt_calendar(d.get("StartCalendarInterval"), d.get("StartInterval"))}
    return {}


def schtasks_info(name, mod):
    """Код последнего запуска и следующий запуск задачи Планировщика Windows.
    Колонки ищем по заголовку: у русской Windows он по-русски."""
    try:
        run = mod.run if mod else (lambda a: subprocess.run(a, capture_output=True, text=True, timeout=30))
        r = run(["schtasks", "/query", "/tn", name, "/fo", "CSV", "/v"])
        if r.returncode:
            return {}
        rows = list(csv.reader(r.stdout.splitlines()))
        if len(rows) < 2:
            return {}
        head, row = [h.strip().lower() for h in rows[0]], rows[1]

        def col(*names):
            for i, h in enumerate(head):
                if any(n in h for n in names) and i < len(row):
                    return row[i].strip()
            return None

        code = col("last result", "последний результат")
        try:
            code = int(code)
        except (TypeError, ValueError):
            code = None
        # 0x41300–0x4130F — служебные «готова / выполняется / ещё не запускалась», не ошибки
        running = code == 0x41301
        if code is not None and 0x41300 <= code <= 0x4130F:
            code = None
        return {"code": code, "running": running, "when": col("next run", "следующего запуска")}
    except Exception:  # noqa: BLE001
        return {}


def _task_of(rec):
    return rec.get("task") or str(rec.get("name", "")).rsplit(".", 1)[-1]


def _is_pub(task):
    return task in PUBLISH_TASKS or task.endswith(("-publish", "_publish"))


def build_status(cfg):
    """Задачи сайта и статус «работает / пауза / не видно»."""
    jobs = []
    root = cfg.get("_root")
    logs_dir = os.path.join(root, "engine", "seo-agent", "data", "logs") if root else None
    auto = automation(root) if root else None
    if auto:
        state, mod = auto
        table = launchctl_table()
        for rec in state.get("tasks") or []:
            task = _task_of(rec)
            j = {"label": rec.get("name"), "task": task, "loaded": bool(rec.get("active")),
                 "code": None, "running": False, "when": None, "logs": []}
            if logs_dir:
                j["logs"].append(os.path.join(logs_dir, task + ".log"))
            if IS_MAC:
                pid, code = table.get(rec.get("name"), (None, None))
                j["code"], j["running"] = code, pid is not None
                info = plist_info(path=rec.get("path"))
                j["when"] = info.get("when")
                j["logs"] += [p for p in info.get("logs") or [] if p]
            elif IS_WIN:
                info = schtasks_info(rec.get("name"), mod)
                j["code"], j["running"], j["when"] = info.get("code"), info.get("running"), info.get("when")
            jobs.append(j)
    # свои задачи вне пакета (сайт публикует своим скриптом): метки launchd из sites.py
    table = launchctl_table()
    for label in cfg.get("publish_jobs") or []:
        if any(j["label"] == label for j in jobs):
            continue
        pid, code = table.get(label, (None, None))
        info = plist_info(label=label)
        jobs.append({"label": label, "task": "publish", "loaded": label in table, "code": code,
                     "running": pid is not None, "when": info.get("when"),
                     "logs": [p for p in info.get("logs") or [] if p], "custom": True})

    pub = [j for j in jobs if _is_pub(j["task"]) or j.get("custom")]
    if cfg.get("status"):                 # ручная отметка, если автоматикой не видно
        status = cfg["status"]
    elif pub:
        status = "active" if any(j["loaded"] for j in pub) else "paused"
    else:
        status = "unknown"                # решится по публикациям в build_site
    when = next((j["when"] for j in pub if j["loaded"] and j.get("when") and j["task"] != "fill"), None) \
        or next((j["when"] for j in pub if j["loaded"] and j.get("when")), None)
    return {"status": status, "jobs": jobs, "schedule": cfg.get("schedule") or when}


# ─── версия завода ──────────────────────────────────────────────────────────
def read_version(path):
    if not path:
        return None
    try:
        with open(os.path.join(_x(path), "VERSION"), encoding="utf-8") as f:
            return f.read().strip().splitlines()[0].strip()
    except (OSError, IndexError):
        return None


def _vkey(v):
    try:
        return tuple(int(x) for x in re.findall(r"\d+", v)[:3])
    except (TypeError, ValueError):
        return ()


def latest_version(use_api, local):
    """Свежая выпущенная версия пакета; без сети — самая свежая из своих установок."""
    best = None
    if use_api:
        try:
            req = urllib.request.Request(LATEST_URL, headers={"User-Agent": "komandnyy-centr/1.0"})
            with urllib.request.urlopen(req, timeout=10) as r:
                best = (json.loads(r.read().decode("utf-8")) or {}).get("version")
        except Exception:  # noqa: BLE001
            best = None
    for v in local:
        if v and (best is None or _vkey(v) > _vkey(best)):
            best = v
    return best


# ─── здоровье сайта ──────────────────────────────────────────────────────────
# «Сайт не отвечает» — настоящая поломка (разбор 28.09), а не журнал, который можно
# перечитать неправильно. Проверяем главную страницу самим HTTP-запросом: код завода
# может быть зелёным, а хостинг/сервер — лежать.
def build_health(url, use_api):
    if not use_api or not url:
        return _none("не проверялось")
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (compatible; komandnyy-centr-health/1.0)"})
    try:
        with urllib.request.urlopen(req, timeout=12) as r:
            return {"source": "http", "ok": True, "code": r.getcode()}
    except OSError as e:
        # HTTPError (4xx/5xx) — тоже OSError, но код есть: 4xx это сайт ответил (не «лежит»),
        # 5xx/обрыв соединения — настоящая недоступность.
        code = getattr(e, "code", None)
        if code is not None:
            return {"source": "http", "ok": code < 500, "code": code}
        return {"source": "http", "ok": False, "code": None, "note": str(e)[:160]}


def build_version(cfg, latest):
    v = read_version(cfg.get("_root"))
    if not v:
        return _none(cfg.get("version_note") or "у сайта свой конвейер, не пакет завода")
    return {"source": "VERSION", "value": v, "latest": latest,
            "behind": bool(latest and _vkey(v) < _vkey(latest))}


# ─── выпуск статей: даты публикаций ─────────────────────────────────────────
def dates_frontmatter(spec):
    """Даты из шапки .md/.mdx: первое непустое из полей. Черновик — не публикация."""
    fields = spec.get("fields") or ["date", "publishedAt", "pubDate", "published", "created"]
    out = []
    for pattern in spec["globs"]:
        for path in glob.glob(_x(pattern)):
            fm = read_frontmatter(path)
            if spec.get("skip_draft", True) and str(fm.get("draft")).strip().lower() in ("true", "yes", "1"):
                continue
            for fld in fields:
                d = _as_date_local(fm.get(fld))
                if d:
                    out.append(d)
                    break
    return out


def _rows_of(data, keys=("items", "posts", "guides", "articles", "docs")):
    if isinstance(data, dict):
        for k in keys:
            if isinstance(data.get(k), list):
                return data[k]
    return data if isinstance(data, list) else None


def dates_json(spec):
    """Даты из одного JSON-массива (posts.json): поле date у каждой записи."""
    try:
        with open(_x(spec["path"]), encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return None
    rows = _rows_of(data, spec.get("list_keys") or ("items", "posts", "guides", "articles", "docs"))
    if rows is None:
        return None
    out = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        if spec.get("where"):
            k, v = spec["where"]
            if row.get(k) != v:
                continue
        for fld in spec.get("fields") or ["date", "publishedAt"]:
            d = _as_date_local(row.get(fld))
            if d:
                out.append(d)
                break
    return out


def dates_json_files(spec):
    """Статья = свой .json (content_format: json): дата из publishedAt / date."""
    fields = spec.get("fields") or ["publishedAt", "date", "published", "pubDate"]
    out = []
    for pattern in spec["globs"]:
        for path in glob.glob(_x(pattern)):
            try:
                with open(path, encoding="utf-8") as f:
                    row = json.load(f)
            except (OSError, ValueError):
                continue
            if not isinstance(row, dict) or str(row.get("draft")).lower() in ("true", "1"):
                continue
            for fld in fields:
                d = _as_date_local(row.get(fld))
                if d:
                    out.append(d)
                    break
    return out


def _http_json(url, headers=None, timeout=25):
    req = urllib.request.Request(url, headers=dict({"User-Agent": "komandnyy-centr/1.0"}, **(headers or {})))
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def dates_http_json(spec):
    """Даты с живого сайта (API CMS): отвечает сайт, а не копия у тебя на диске."""
    try:
        data = _http_json(spec["url"])
    except Exception:  # noqa: BLE001
        return None
    rows = data.get(spec.get("list_key") or "docs") if isinstance(data, dict) else data
    out = []
    for row in rows or []:
        for fld in spec.get("fields") or ["publishedAt", "date"]:
            d = _as_date_local((row or {}).get(fld))
            if d:
                out.append(d)
                break
    return out


def dates_wordpress(spec):
    """WordPress: публичный REST API, записи за последние ~100 дней постранично."""
    base = spec["url"].rstrip("/")
    after = (today() - dt.timedelta(days=FETCH_DAYS + 40)).isoformat() + "T00:00:00"
    out, page = [], 1
    while page <= 20:
        url = "%s/wp-json/wp/v2/%s?per_page=100&page=%d&_fields=date&after=%s" % (
            base, spec.get("type", "posts"), page, urllib.parse.quote(after))
        try:
            rows = _http_json(url)
        except urllib.error.HTTPError as e:
            if e.code == 400 and page > 1:     # страницы кончились
                break
            return None if page == 1 else out
        except Exception:  # noqa: BLE001
            return None if page == 1 else out
        if not rows:
            break
        out += [d for d in (_as_date(r.get("date")) for r in rows) if d]
        if len(rows) < 100:
            break
        page += 1
    return out


def dates_git_added(spec):
    """День, когда файл статьи впервые попал в git сайта (статический сайт: коммит = выкат)."""
    res = subprocess.run(["git", "-C", _x(spec["repo"]), "log", "--diff-filter=A", "--format=@%cs",
                          "--name-only", "--", spec["path"]],
                         capture_output=True, text=True, timeout=60)
    if res.returncode != 0:
        return None
    out, cur = [], None
    for ln in res.stdout.splitlines():
        if ln.startswith("@"):
            cur = ln[1:].strip()
        elif ln.strip() and cur:
            out.append(cur)
    return out


def dates_regex(spec):
    """Дата из самой страницы (статика: JSON-LD datePublished)."""
    rx = re.compile(spec["regex"])
    out = []
    for pattern in spec["globs"]:
        for path in glob.glob(_x(pattern)):
            try:
                with open(path, encoding="utf-8", errors="replace") as f:
                    m = rx.search(f.read(200000))
            except OSError:
                continue
            if m:
                out.append(_as_date(m.group(1)))
    return [d for d in out if d]


def dates_ledger(spec):
    """Журнал выпуска завода (engine/content-factory/data/ledger/ДАТА.json).
    Запасной вариант: он знает, что завод опубликовал или записал в репозиторий,
    но не видит, доехала ли статья до живого сайта. Ведётся с пакета 1.21."""
    states = spec.get("states") or ("published", "saved", "exported")
    out = []
    for path in glob.glob(os.path.join(_x(spec["dir"]), "*.json")):
        try:
            with open(path, encoding="utf-8") as f:
                data = json.load(f)
        except (OSError, ValueError):
            continue
        day = data.get("day") or _as_date(os.path.basename(path))
        for e in (data.get("entries") or {}).values():
            if isinstance(e, dict) and e.get("state") in states:
                out.append(_as_date_local(e.get("at")) or day)
    return out if out or glob.glob(os.path.join(_x(spec["dir"]), "*.json")) else None


def _ssh(host, cmd, timeout=30, extra=None):
    return subprocess.run(["ssh"] + list(extra or []) + ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", host, cmd],
                          capture_output=True, text=True, timeout=timeout)


def dates_ssh_glob(spec):
    """Даты из шапок статей, которые лежат на сервере (завод работает там)."""
    remote = ("for f in %s; do sed -n '2,25p' \"$f\" | grep -m1 -E '^(%s):' ; done 2>/dev/null"
              % (spec["glob"], "|".join(spec.get("fields") or ["date"])))
    try:
        res = _ssh(spec["host"], remote, timeout=40)
    except Exception:  # noqa: BLE001
        return None
    if res.returncode not in (0, 1):
        return None
    return [m.group(1) for m in (_DATE_RE.search(ln) for ln in res.stdout.splitlines()) if m]


PUB_READERS = {"frontmatter": dates_frontmatter, "json": dates_json, "json_files": dates_json_files,
               "http_json": dates_http_json, "wordpress": dates_wordpress, "git_added": dates_git_added,
               "regex": dates_regex, "ledger": dates_ledger, "ssh_glob": dates_ssh_glob}
NET_KINDS = {"http_json", "wordpress", "ssh_glob"}


def build_pubs(cfg, days, use_api):
    spec = cfg.get("pubs")
    if not spec:
        return _none("не описано, откуда брать даты публикаций (sites.py → pubs)")
    kind = spec.get("kind")
    if kind not in PUB_READERS:
        return _none("неизвестный источник дат: %s" % kind)
    if kind in NET_KINDS and not use_api:
        return _none("сбор без сети")
    try:
        dates = PUB_READERS[kind](spec)
    except Exception as e:  # noqa: BLE001
        return _none("чтение дат упало: %s" % type(e).__name__)
    if dates is None:
        if kind == "ledger":
            return _none("статей нет в папке сайта из site.config.yml, журнала выпуска тоже — "
                         "укажи сайту pubs в sites.py")
        return _none("источник дат недоступен (%s)" % kind)
    last_day = days[-1]
    cfg["_pub_dates"] = list(dates)        # для плана по договору (build_contract)
    hist = {}
    for d in dates:
        if d <= last_day:
            hist[d] = hist.get(d, 0) + 1
    series = [hist.get(d, 0) for d in days]
    past = sorted(hist)
    plan = float(cfg.get("plan") or 0)
    closed = series[:-1]                          # сегодня ещё идёт

    # План менялся (5 → 10 в день с какой-то даты) — каждый день сверяем с тем планом,
    # что действовал в тот день. plan_history в sites.py: [("2026-09-24", 10), ...]
    hist_plan = sorted(cfg.get("plan_history") or [])

    def plan_of(d):
        if hist_plan:
            cur = 0.0
            for since, p in hist_plan:
                if d >= since:
                    cur = float(p)
            return cur
        if cfg.get("plan_since") and d < cfg["plan_since"]:
            return 0.0
        return plan

    # «Выпуск за 7 дней» — последние 7 ПОЛНЫХ дней: публикации идут днём, и утренний
    # сбор с сегодняшним днём внутри окна занижал бы план. Дни без плана выпадают.
    win_days = [d for d in days[-8:-1] if plan_of(d) > 0] if plan else days[-8:-1]
    if plan and not win_days:
        win_days = days[-2:-1]
    d7 = sum(hist.get(d, 0) for d in win_days)
    prev7 = sum(hist.get(d, 0) for d in days[-15:-8])
    rate = None
    if plan > 0:
        pool = [(d, n) for d, n in zip(days[:-1], closed) if plan_of(d) > 0]
        if cfg.get("_paused_since"):
            pool = [(d, n) for d, n in pool if d < cfg["_paused_since"]]
        if pool:
            rate = round(sum(1 for d, n in pool if n >= plan_of(d)) / len(pool), 3)
    # простой — только по дням с планом: пауза и дни до запуска серию обрывают
    silent = 0
    for d, n in zip(reversed(days[:-1]), reversed(closed)):
        if plan and plan_of(d) <= 0:
            break
        if n == 0:
            silent += 1
        else:
            break
    note = None
    if kind == "ledger":
        note = "по журналу завода: дошло ли до сайта, он не видит"
    return {
        "source": kind, "series": series, "today": series[-1],
        "yesterday": series[-2] if len(series) > 1 else None,
        "d7": d7, "d7_days": len(win_days), "prev_d7": prev7, "d30": sum(series),
        "plan_d7": round(sum(plan_of(d) for d in win_days), 1) if plan else None,
        "plan_d30": round(plan * len(days), 1) if plan else None,
        "plan_yesterday": plan_of(days[-2]) if plan and len(days) > 1 else None,
        "plan_rate_30d": rate, "silent_days": silent,
        "total": len([d for d in dates if d <= last_day]),
        "last_date": past[-1] if past else None, "note": note,
    }


# ─── очередь и запас тем ────────────────────────────────────────────────────
def free_topics(backlog_csv, used_csv, key="primary_keyword"):
    """Сколько тем бэклога ЕЩЁ НЕ использовано: строки минус то, что в used.
    Завод не чистит бэклог при публикации, а ведёт отдельный topics_used.csv —
    считать все строки бэклога значит показывать запас, которого уже нет."""
    if not os.path.exists(backlog_csv):
        return -1

    def _keys(path):
        if not os.path.exists(path):
            return set()
        with open(path, encoding="utf-8-sig") as f:
            return {(r.get(key) or "").strip().lower() for r in csv.DictReader(f) if (r.get(key) or "").strip()}

    used = _keys(used_csv)
    with open(backlog_csv, encoding="utf-8-sig") as f:
        rows = list(csv.DictReader(f))
    if not used:
        return len(rows)
    return sum(1 for r in rows if (r.get(key) or "").strip().lower() not in used)


def _json_len(spec):
    with open(_x(spec["path"]), encoding="utf-8") as f:
        data = json.load(f)
    if isinstance(data, dict):
        data = list(data.values()) if spec.get("dict_len") else (data.get(spec.get("list_key") or "items") or [])
    if spec.get("where"):
        k, v = spec["where"]
        vs = v if isinstance(v, (list, tuple)) else [v]
        data = [r for r in data if isinstance(r, dict) and r.get(k) in vs]
    return len(data)


def build_queue(cfg, use_api):
    spec = cfg.get("queue")
    if not spec:
        return _none(cfg.get("queue_note") or "очередь готовых статей не ведётся")
    ready, last_future = None, None
    kind = spec.get("kind", "dir")
    try:
        if kind == "dir":
            exts = tuple(spec.get("exts") or (".md", ".mdx", ".json", ".html"))
            ready = 0
            for pattern in spec["globs"]:
                ready += len([p for p in glob.glob(_x(pattern)) if p.endswith(exts)])
        elif kind == "json":
            ready = _json_len(spec)
        elif kind == "future_frontmatter":
            # блог по расписанию: статьи уже лежат с будущей датой
            t = today().isoformat()
            ready = 0
            for pattern in spec["globs"]:
                for path in glob.glob(_x(pattern)):
                    d = _as_date(read_frontmatter(path).get(spec.get("field") or "date"))
                    if d and d > t:
                        ready += 1
                        last_future = max(last_future or d, d)
        elif kind == "ssh_count" and use_api:
            res = _ssh(spec["host"], spec["cmd"], timeout=25)
            ready = int(res.stdout.strip().splitlines()[-1]) if res.returncode == 0 and res.stdout.strip() else None
    except Exception:  # noqa: BLE001
        ready = None
    backlog = None
    bspec = cfg.get("backlog")
    if bspec:
        try:
            if bspec.get("kind") == "csv_minus_used":
                n = free_topics(_x(bspec["path"]), _x(bspec["used"]), bspec.get("key") or "primary_keyword")
                backlog = n if n >= 0 else None
            elif bspec.get("kind") == "json":
                backlog = _json_len(bspec)
        except Exception:  # noqa: BLE001
            backlog = None
    if ready is None and backlog is None:
        return _none("очередь не читается")
    plan = float(cfg.get("plan") or 0)
    days_ready = round(ready / plan, 1) if (ready is not None and plan) else None
    if kind == "future_frontmatter" and ready:
        days_ready = float((dt.date.fromisoformat(last_future) - today()).days)
    return {"source": kind, "ready": ready, "backlog": backlog, "days_ready": days_ready,
            "note": spec.get("note")}


# ─── ошибки ─────────────────────────────────────────────────────────────────
# Два уровня: «error» — сбой (упал скрипт, не прошёл деплой, ключ отозван),
# «warn» — завод отработал, но статьи задержаны его же проверками качества (⛔ HOLD).
# Второе не поломка, но публикации из-за него встают, поэтому тоже на виду.
_ERR_RE = re.compile(r"(Traceback|\bERROR\b|\bError\b|Exception|✗|❌|⛔|FAILED|FATAL|fatal:|"
                     r"exit code [1-9]|rc=[1-9]|упал|ошибк[аи]\b|не прош[её]л)", re.I)
_NOISE_RE = re.compile(r"(0 errors|no errors|errors: 0|ошибок: 0|без ошибок|✗ 0\b|"
                       r"DeprecationWarning|NotOpenSSLWarning|urllib3 v2|\[WARNING\]| WARNING |"
                       r"\[INFO\]| INFO |\[DEBUG\])", re.I)
# «hold_reason» и «held» — так это будет называться в будущем формате пакета (fill с held-статьями
# выходит кодом 0 и печатает сводку «задержано N (причины)»): ловим оба слова, а не только «задержан»,
# чтобы старые и новые установки читались одной логикой (разбор 28.09).
_HOLD_RE = re.compile(r"(⛔|\bHOLD\b|hold_reason|\bheld\b|задержан|не прошла проверку вёрстки)", re.I)
# роутер LLM ушёл на запасной бэкенд — предупреждение, не сбой (не отработает запасной — будет «✗ …»).
# Обложки: Grok Imagine отказал → «…в запасной генератор» (Higgsfield дорисовал) — тоже не сбой.
_FALLBACK_RE = re.compile(r"(llm\[[^\]]+\] бэкенд \S+ упал|в запасной генератор)")
_TS_RE = re.compile(r"(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})")
_PREFIX_RE = re.compile(r"^\[?\d{4}-\d{2}-\d{2}[ T][\d:,.]+\]?\s*(\[?(ERROR|CRITICAL|FATAL)\]?\s*)?")
_RUN_START_RE = re.compile(r"^Проверка публикаций на проде")   # первая строка прогона verify


def _tail(path, max_bytes=60000):
    try:
        with open(path, "rb") as f:
            f.seek(0, 2)
            size = f.tell()
            f.seek(max(0, size - max_bytes))
            return f.read().decode("utf-8", "replace").splitlines()
    except OSError:
        return []


# Токены в текстах ошибок прячем: страницу могут выложить на сервер или переслать
_SECRET_RE = re.compile(r"(\bbot\d{6,}:[A-Za-z0-9_-]{20,}|\b\d{6,}:AA[A-Za-z0-9_-]{20,}|\by0_[A-Za-z0-9_-]{20,}"
                        r"|\bsk-[A-Za-z0-9_-]{16,}|\bxai-[A-Za-z0-9_-]{16,}|\bgh[pousr]_[A-Za-z0-9]{20,}"
                        r"|(?i:(?:oauth|bearer|token|key|secret|password)[\"']?\s*[=: ]\s*)[\"']?[A-Za-z0-9._-]{16,})")


def _mask(text):
    return _SECRET_RE.sub(lambda m: m.group(0)[:6] + "…СКРЫТО", text or "")


def _clean(line):
    return _mask(_PREFIX_RE.sub("", line.strip()).strip())


def _norm(text):
    t = re.sub(r"^Traceback → ", "", text or "")
    return re.sub(r"\d+", "#", t)[:120]


def _level(text):
    return "warn" if _HOLD_RE.search(text) else "error"


def _mtime(path):
    try:
        return dt.datetime.fromtimestamp(os.path.getmtime(_x(path)), TZ)
    except (OSError, TypeError, ValueError):
        return None


def scan_log(path, since, label, lines=None, mtime=None):
    """Строки-ошибки из хвоста журнала, если файл трогали за окно. Дедуп по тексту."""
    if lines is None:
        mtime = _mtime(path)
        if mtime is None or mtime < since:
            return []
        lines = _tail(_x(path))
    elif mtime is None or mtime < since:
        return []
    # Журнал без меток времени: время файла — время последней дописки, а не строки.
    # Смотрим только последний прогон (от его заголовка), иначе вчерашнее всплывёт сегодняшним.
    # Журнал verify режем по заголовку прогона всегда: одна строка с датой не должна отключать обрезку.
    starts = [i for i, ln in enumerate(lines) if _RUN_START_RE.match(ln.strip())]
    if starts:
        lines = lines[starts[-1]:]
    elif not any(_TS_RE.search(ln) for ln in lines):
        lines = lines[-40:]
    found, last_ts, cur_noise = [], None, False
    fb_tail = 0   # хвост под «бэкенд X упал» (JSON ответа API) — до пустой строки, не дальше 12
    for i, ln in enumerate(lines):
        if fb_tail:
            fb_tail = 0 if not ln.strip() else fb_tail - 1
            continue
        m = _TS_RE.search(ln)
        if m:
            try:
                last_ts = dt.datetime(int(m.group(1)[:4]), int(m.group(1)[5:7]), int(m.group(1)[8:10]),
                                      int(m.group(2)), int(m.group(3)), tzinfo=TZ)
            except ValueError:
                pass
            cur_noise = bool(_NOISE_RE.search(ln))
        elif cur_noise:
            continue   # многострочный хвост под [WARNING]/[INFO] — подробности, не ошибка
        is_hold = bool(_HOLD_RE.search(ln))
        # Будущий формат пакета печатает сводку про held ЧЕРЕЗ log.info (код выхода 0) —
        # обычный фильтр её бы съел как [INFO]-шум. HOLD-строку пропускаем всегда: это
        # не «нет ошибки», а «есть, но не поломка» (жёлтое, не красное) — разбор 28.09.
        if not is_hold and (not _ERR_RE.search(ln) or _NOISE_RE.search(ln)):
            continue
        text = _clean(ln)
        if not text or text[0] in "<·•-*":
            continue
        fallback = bool(_FALLBACK_RE.search(text))
        if fallback and text.rstrip().endswith("{"):
            fb_tail = 12
        if last_ts and last_ts < since:
            continue
        if text.startswith("Traceback"):
            tail = [x.strip() for x in lines[i + 1:i + 40] if x.strip()]
            exc = next((x for x in tail if re.match(r"^[A-Za-z_.]+(Error|Exception)\b", x)), None)
            text = "Traceback → " + (exc or (tail[-1] if tail else ""))
        elif text.endswith(":"):
            nxt = [_clean(x) for x in lines[i + 1:i + 5] if x.strip()][:3]
            if nxt:
                text = text + " " + "; ".join(nxt)
        found.append({"when": (last_ts or mtime).isoformat(timespec="minutes"),
                      "where": label, "text": text[:300], "level": "warn" if fallback else _level(text)})
    uniq = {}
    for e in found:
        key = re.sub(r"\d+", "#", e["text"])[:160]
        if key in uniq:
            uniq[key]["repeat"] = uniq[key].get("repeat", 1) + 1
            uniq[key]["when"] = max(uniq[key]["when"], e["when"])
        else:
            uniq[key] = e
    newest = sorted(uniq.values(), key=lambda e: e["when"], reverse=True)
    return sorted(newest, key=lambda e: e["level"] != "error")[:10]


def _fresh_tail_line(paths):
    """Последняя строка-ошибка самого свежего из журналов задачи."""
    best = None
    for p in paths:
        mt = _mtime(p) if p else None
        if mt and (best is None or mt > best[0]):
            best = (mt, p)
    if not best:
        return None, None
    raw = [x for x in _tail(_x(best[1]), 20000) if x.strip()]
    # уровень [ERROR] смотрим до чистки префикса: иначе итог прогона «N материалов
    # задержано проверками» терялся, и код 1 от холдов красился как сбой
    errs = [c for c in (_clean(x) for x in raw if _ERR_RE.search(x) and not _NOISE_RE.search(x))
            if c and c[:1] not in "<·•"]
    return (errs[-1][:240] if errs else None), best[0]


def build_errors(cfg, status, pubs, queue, health=None):
    since = dt.datetime.now(TZ) - dt.timedelta(hours=ERROR_WINDOW_H)
    clean_since = dt.datetime.now(TZ) - dt.timedelta(hours=30)
    items, seen = [], set()
    jobs = status["jobs"]
    active = status["status"] == "active"

    # 0) сайт не отвечает — реальная поломка (завод может быть зелёным, а хостинг лежать);
    # без времени — квитирование её не прячет, починка видна сама на следующем прогоне.
    if health and health.get("source") == "http" and health.get("ok") is False:
        detail = (" (код %s)" % health["code"]) if health.get("code") else \
                 ((" — " + health["note"]) if health.get("note") else "")
        items.append({"level": "error", "where": "сайт",
                      "text": ("сайт не отвечает%s — проверить хостинг/сервер" % detail),
                      "when": None})

    # 1) задачи завода, завершившиеся с ненулевым кодом (идущую прямо сейчас не трогаем:
    #    код у неё от прошлого прогона, а журнал уже от нынешнего)
    for j in jobs:
        code = j.get("code")
        if code in (0, None) or j.get("running"):
            continue
        detail, mt = _fresh_tail_line(j.get("logs") or [])
        if mt is not None and mt < since:
            items.append({"level": "warn", "where": j["label"],
                          "text": "последний известный запуск — код %s; журнал задачи не обновлялся с %s"
                                  % (code, mt.strftime("%d.%m")), "when": mt.isoformat(timespec="minutes")})
            continue
        text = "последний запуск завершился с кодом %s" % code + (" — " + detail if detail else "")
        items.append({"level": _level(detail or ""), "where": j["label"], "text": text[:300],
                      "when": mt.isoformat(timespec="minutes") if mt else None})
        if detail:
            seen.add(_norm(detail))

    # 2) строки-ошибки из журналов за трое суток. Журнал задачи, которая в последний раз
    #    отработала чисто, — только за 30 часов: ошибка позавчера после чистого прогона уже починена.
    clean_logs = {os.path.realpath(_x(p)) for j in jobs if j.get("code") == 0 for p in j.get("logs") or [] if p}
    codes = [j.get("code") for j in jobs if j.get("loaded") and j.get("code") is not None]
    all_clean = bool(codes) and all(c == 0 for c in codes)
    real = set()
    for p in list(cfg.get("logs") or []) + [p for j in jobs for p in j.get("logs") or []]:
        if not p:
            continue
        rp = os.path.realpath(_x(p))
        if rp in real:
            continue
        real.add(rp)
        win = clean_since if (all_clean or rp in clean_logs) else since
        for e in scan_log(p, win, os.path.basename(_x(p))):
            k = _norm(e["text"])
            if k not in seen:
                seen.add(k)
                items.append(e)
    for host, path in (cfg.get("remote_logs") or []):      # журналы завода на сервере
        if not cfg.get("_use_api"):
            break
        try:
            res = _ssh(host, "stat -c %%Y %s && tail -c 60000 %s" % (path, path))
        except Exception:  # noqa: BLE001
            res = None
        if res is None or res.returncode != 0:
            items.append({"level": "warn", "where": "%s:%s" % (host, os.path.basename(path)),
                          "text": "журнал на сервере не прочитался по SSH", "when": None})
            continue
        out = res.stdout.splitlines()
        try:
            mt = dt.datetime.fromtimestamp(int(out[0].strip()), TZ)
        except (ValueError, IndexError):
            mt = None
        for e in scan_log(path, since, "%s:%s" % (host, os.path.basename(path)), lines=out[1:], mtime=mt):
            if _norm(e["text"]) not in seen:
                seen.add(_norm(e["text"]))
                items.append(e)

    # 3) конвейер работает, а статей нет
    plan = float(cfg.get("plan") or 0)
    if active and plan > 0 and isinstance(pubs, dict) and pubs.get("source") != "none":
        if pubs.get("silent_days", 0) >= 2 and (pubs.get("today") or 0) > 0:
            items.insert(0, {"level": "warn", "where": "выпуск",
                             "text": "был простой %d дн. — сегодня снова выходит (%d)"
                                     % (pubs["silent_days"], pubs["today"]), "when": None})
        elif pubs.get("silent_days", 0) >= 2:
            items.insert(0, {"level": "error", "where": "выпуск",
                             "text": "%d дн. подряд ни одной статьи при плане %g/день"
                                     % (pubs["silent_days"], plan), "when": None})
        else:
            plan_y = pubs.get("plan_yesterday")
            plan_y = plan if plan_y is None else plan_y
            if pubs.get("yesterday") is not None and pubs["yesterday"] < plan_y:
                items.insert(0, {"level": "warn", "where": "выпуск",
                                 "text": "вчера %d из %g по плану" % (pubs["yesterday"], plan_y), "when": None})
    if active and isinstance(queue, dict) and queue.get("ready") == 0 and plan > 0:
        items.append({"level": "warn", "where": "очередь",
                      "text": "очередь готовых статей пуста — публиковать завтра нечего", "when": None})
    elif active and isinstance(queue, dict) and queue.get("days_ready") is not None \
            and queue["days_ready"] < 3 and plan > 0:
        items.append({"level": "warn", "where": "очередь",
                      "text": "готовых статей на %s дн." % str(queue["days_ready"]).replace(".", ","), "when": None})
    for note in cfg.get("known_issues") or []:
        items.insert(0, {"level": note.get("level", "warn"), "where": note.get("where", "заметка"),
                         "text": note["text"], "when": None})

    # Квитирование (ack.json): «ошибки до этого момента разобраны». Код выхода задачи
    # живёт до следующего запуска по расписанию — после ручной починки он сутки висел бы
    # красным. Пункты без времени (выпуск, очередь, заметки) квитирование не снимает.
    ack = ACK.get(cfg["key"])
    if ack:
        items = [e for e in items if not e.get("when") or e["when"][:16] >= ack[:16]]
    items.sort(key=lambda e: 0 if e["level"] == "error" else 1)
    return {"source": "tasks+logs", "errors": sum(1 for e in items if e["level"] == "error"),
            "warns": sum(1 for e in items if e["level"] == "warn"), "items": items[:24],
            "window_h": ERROR_WINDOW_H}


# ─── Яндекс.Метрика и Вебмастер ─────────────────────────────────────────────
METRIKA_API = "https://api-metrika.yandex.net/stat/v1/data"
WM_API = "https://api.webmaster.yandex.net/v4"


def metrika_query(token, params):
    url = METRIKA_API + "?" + urllib.parse.urlencode(params)
    return _http_json(url, {"Authorization": "OAuth " + token}, timeout=25)


def metrika_daily_engines(token, counter, date1, date2):
    """Визиты из поиска по дням, Яндекс и Google отдельно — одним запросом."""
    resp = metrika_query(token, {
        "ids": counter, "metrics": "ym:s:visits",
        "dimensions": "ym:s:date,ym:s:searchEngineName",
        "filters": "ym:s:trafficSource=='organic'",
        "date1": date1, "date2": date2, "limit": 5000, "accuracy": "full"})
    ya, go = {}, {}
    for row in resp.get("data", []):
        dims = row.get("dimensions") or []
        if len(dims) < 2:
            continue
        d, eng = (dims[0] or {}).get("name"), str((dims[1] or {}).get("name") or "").lower()
        if not d:
            continue
        v = int(round(((row.get("metrics") or [0])[0]) or 0))
        if "яндекс" in eng or "yandex" in eng:
            ya[d] = ya.get(d, 0) + v
        elif "google" in eng:
            go[d] = go.get(d, 0) + v
    return ya, go


def build_traffic(cfg, days, use_api):
    if not use_api:
        return _none("сбор без сети")
    counter = cfg.get("metrika")
    if counter:
        token = tok(cfg, "YANDEX_METRIKA_TOKEN", "METRIKA_TOKEN")
        if not token:
            return _none("нет токена Метрики (YANDEX_METRIKA_TOKEN в .env завода)")
        start = dt.date.fromisoformat(days[0]) - dt.timedelta(days=FETCH_DAYS - DAYS)
        end = dt.date.fromisoformat(days[-1]) - dt.timedelta(days=1)   # вчера — последний полный
        try:
            ya, go = metrika_daily_engines(token, counter, start.isoformat(), end.isoformat())
        except urllib.error.HTTPError as e:
            if e.code in (401, 403):
                return _none("нет доступа к счётчику Метрики %s (токен не от того аккаунта?)" % counter)
            return _none("Метрика ответила ошибкой %s" % e.code)
        except Exception as e:  # noqa: BLE001
            return _none("Метрика не ответила: %s" % type(e).__name__)
        prev_days = _shift(days, -DAYS)
        tot = lambda ds: sum(ya.get(d, 0) + go.get(d, 0) for d in ds)  # noqa: E731
        return {"source": "metrika", "unit": "визиты из поиска",
                "yandex": [ya.get(d, 0) if d < days[-1] else None for d in days],
                "google": [go.get(d, 0) if d < days[-1] else None for d in days],
                "d30": tot(days), "prev_d30": tot(prev_days),
                "d7": tot(days[-8:-1]), "prev_d7": tot(days[-15:-8]), "note": cfg.get("metrika_note")}
    if cfg.get("yw"):
        if not tok(cfg, "YANDEX_WEBMASTER_TOKEN"):
            return _none("нет счётчика Метрики и токена Вебмастера")
        res = yw_clicks(cfg, days)
        if res:
            return res
        return _none("счётчика Метрики нет, а Вебмастер кликов не отдал")
    return _none("ни Метрики, ни Вебмастера у сайта нет")


_WM = {}


def _wm_get(token, path):
    try:
        return _http_json(WM_API + path, {"Authorization": "OAuth " + token})
    except Exception:  # noqa: BLE001
        return None


def wm_host(cfg):
    """(токен, user_id, host_id) сайта в Вебмастере или None.
    Хост ищем в списке сайтов аккаунта: сайт бывает с www, на http, кириллическим."""
    token = tok(cfg, "YANDEX_WEBMASTER_TOKEN")
    if not token:
        return None
    if token not in _WM:
        u = _wm_get(token, "/user/") or {}
        uid = u.get("user_id")
        hosts = ((_wm_get(token, "/user/%s/hosts/" % uid) or {}).get("hosts") or []) if uid else []
        _WM[token] = (uid, hosts)
    uid, hosts = _WM[token]
    if not uid:
        return None
    want = cfg.get("yw_host") or (cfg.get("_env") or {}).get("YANDEX_WEBMASTER_HOST_ID", "").strip()
    if not want:
        dom = cfg["yw"]
        try:
            dom = dom.encode("idna").decode("ascii")
        except UnicodeError:
            pass
        cands = ["https:%s:443" % dom, "https:www.%s:443" % dom, "http:%s:80" % dom, "http:www.%s:80" % dom]
        ids = [h.get("host_id") for h in hosts]
        want = next((c for c in cands if c in ids), None)
        if not want and not hosts:
            want = cands[0]
    return (token, uid, want) if want else None


def yw_clicks(cfg, days):
    h = wm_host(cfg)
    if not h:
        return None
    token, uid, host = h
    start = dt.date.fromisoformat(days[0]) - dt.timedelta(days=FETCH_DAYS - DAYS)
    r = _wm_get(token, "/user/%s/hosts/%s/search-queries/all/history/?query_indicator=TOTAL_CLICKS"
                "&date_from=%s&date_to=%s" % (uid, host, start.isoformat(), days[-1]))
    pts = ((r or {}).get("indicators") or {}).get("TOTAL_CLICKS")
    if pts is None:
        return None
    by = {}
    for p in pts:
        d = _as_date(p.get("date"))
        if d:
            by[d] = by.get(d, 0) + int(float(p.get("value") or 0))
    prev_days = _shift(days, -DAYS)
    return {"source": "yandex_webmaster", "unit": "клики из Яндекса",
            "yandex": [by.get(d, 0) if d < days[-1] else None for d in days], "google": None,
            "d30": sum(by.get(d, 0) for d in days), "prev_d30": sum(by.get(d, 0) for d in prev_days),
            "d7": sum(by.get(d, 0) for d in days[-8:-1]), "prev_d7": sum(by.get(d, 0) for d in days[-15:-8]),
            "note": "Метрики нет — клики из поиска Яндекса по Вебмастеру (Google не виден)"}


def build_index_site(cfg, days, use_api):
    """Страниц сайта в индексе Яндекса — история Вебмастера (у кого нет журнала статей завода)."""
    if not cfg.get("yw"):
        return _none("сайт не подтверждён в Вебмастере")
    if not use_api:
        return _none("сбор без сети")
    h = wm_host(cfg)
    if not h:
        return _none("нет токена Вебмастера (YANDEX_WEBMASTER_TOKEN в .env завода)"
                     if not tok(cfg, "YANDEX_WEBMASTER_TOKEN") else "сайта нет в этом аккаунте Вебмастера")
    token, uid, host = h
    start = dt.date.fromisoformat(days[0]) - dt.timedelta(days=FETCH_DAYS - DAYS)
    r = _wm_get(token, "/user/%s/hosts/%s/search-urls/in-search/history/?date_from=%sT00:00:00%%2B03:00"
                % (uid, host, start.isoformat()))
    hist = (r or {}).get("history")
    if not hist:
        return _none("Вебмастер не отдал историю индекса")
    pts = {}
    for p in hist:
        d = _as_date(p.get("date"))
        if d:
            pts[d] = int(p.get("value") or 0)
    # Вебмастер обновляет число раз в 1–3 дня — между замерами держим прошлое значение
    series, last = [], None
    known = sorted(pts)
    before = [d for d in known if d < days[0]]
    if before:
        last = pts[before[-1]]
    for d in days:
        if d in pts:
            last = pts[d]
        series.append(last)
    first_val = next((v for v in series if v is not None), None)
    now = series[-1]
    prev30 = pts[before[-1]] if before else None
    base = prev30 if prev30 is not None else first_val
    summ = _wm_get(token, "/user/%s/hosts/%s/summary/" % (uid, host)) or {}
    return {"source": "yandex_webmaster", "series": series, "now": now,
            "delta_30d": (now - base) if (now is not None and base is not None) else None,
            "last_update": known[-1] if known else None,
            "excluded": summ.get("excluded_pages_count"), "sqi": summ.get("sqi")}


# ─── индекс статей завода: круг «Яндекс и Google» ───────────────────────────
# Из всех статей, которые выпустил завод, — сколько в поиске Яндекса и сколько в индексе
# Google (решение Кости 2026-10-05: «намного наглядней кругом»). Так же считают его
# командный центр и командный центр внутри завода (1.27.11). Статьи — журнал завода;
# Яндекс — Вебмастер (у сайта до INDEX_FULL_SCAN_MAX страниц в поиске — список целиком, у
# большого — лента событий «появилась / выпала» с памятью); Google — URL Inspection каждой
# статьи (gindex.py) с кэшем. Память у каждого сайта своя: data/index_state/<key>.json.
# Проверки Google всех сайтов идут ПОСЛЕ сбора, одной очередью и под одним потолком времени
# на всю сборку (gindex.G_BUDGET_S) — см. finish_google().
JOURNAL = os.path.join("engine", "content-factory", "data", "topics_used.csv")
JOURNAL_OUT = {"published", "exported", "saved"}   # вышла: выложена / ушла в git сайта / файл записан
INDEX_STATE_DIR = os.path.join(HERE, "data", "index_state")
INDEX_FULL_SCAN_MAX = 3000     # страниц в поиске: до стольки список выкачиваем целиком (по 100 за запрос)
INDEX_WALK_MAX_PAGES = 600     # потолок обхода ленты событий за прогон — 60 000 событий
# свой командный центр завода (1.27.11+) тоже проверяет статьи в Google — берём его свежие
# ответы, чтобы не тратить квоту дважды (только чтение, файл установки не трогаем)
FACTORY_INDEX_STATE = os.path.join("engine", "komcentr", "data", "index_state.json")
_G_PENDING = []   # круги, ждущие общей очереди проверок Google


def _norm_path(url):
    """Адрес → путь для сравнения: без хоста, запроса, «/» и «.html» в конце, в нижнем регистре."""
    u = str(url or "")
    p = urllib.parse.urlsplit(u).path if "://" in u else u.split("?")[0].split("#")[0]
    p = urllib.parse.unquote(p).strip().lower().rstrip("/")
    return (p[:-5] if p.endswith(".html") else p) or "/"


def factory_articles(cfg):
    """{адрес статьи: дата выхода} по журналу завода topics_used.csv — только вышедшие.
    Адрес — колонка url журнала; нет её — база сайта + префикс блога + слаг, как у verify."""
    root = cfg.get("_root")
    path = os.path.join(root, JOURNAL) if root else None
    if not path or not os.path.exists(path):
        return None
    conf = read_site_config(os.path.join(root, "site.config.yml"))
    base = (cfg.get("url") or "").rstrip("/")
    prefix = conf.get("stack.blog_url_prefix")
    prefix = "blog" if prefix is None else str(prefix).strip().strip("/")
    suffix = ".html" if str(conf.get("stack.url_style") or "").strip().lower() == "html" else "/"
    t = today().isoformat()
    out, slugs = {}, set()
    try:
        with open(path, encoding="utf-8-sig", newline="") as f:
            for r in csv.DictReader(f):
                slug = (r.get("slug") or "").strip()
                st = (r.get("status") or "published").strip().lower()
                if not slug or slug in slugs or st not in JOURNAL_OUT:
                    continue
                d = _as_date(r.get("date"))
                if d and d > t:
                    continue
                url = (r.get("url") or "").strip()
                if not url.startswith("http"):
                    if not base.startswith("http"):
                        continue
                    url = base + "/" + (prefix + "/" if prefix else "") + slug + suffix
                slugs.add(slug)
                out[url] = d
    except (OSError, csv.Error):
        return None
    return out or None


def _state_path(key):
    return os.path.join(INDEX_STATE_DIR, re.sub(r"[^A-Za-z0-9_.-]+", "-", str(key or "site")) + ".json")


def _load_state(key):
    try:
        with open(_state_path(key), encoding="utf-8") as f:
            st = json.load(f)
        return st if isinstance(st, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_state(key, state):
    path = _state_path(key)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, path)


def _wm_walk(token, path, stop=None, max_pages=INDEX_WALK_MAX_PAGES):
    """Постраничная выборка Вебмастера по 100. stop(запись) → True — дальше не идём
    (лента событий идёт от новых к старым). → (записи, дошли ли до конца или до stop);
    None — Вебмастер не ответил посреди обхода."""
    out, off = [], 0
    for _ in range(max_pages):
        r = _wm_get(token, "%s%soffset=%d&limit=100" % (path, "&" if "?" in path else "?", off))
        if r is None:
            return None
        batch = r.get("samples") or []
        for x in batch:
            if stop and stop(x):
                return out, True
            out.append(x)
        off += 100
        if len(batch) < 100 or off >= (r.get("count") or 0):
            return out, True
    return out, False


def build_index_articles(cfg, arts, days, use_api, state):
    """Сколько статей завода в поиске Яндекса — по дням.

    Сайт до INDEX_FULL_SCAN_MAX страниц в поиске: список целиком, сверка со статьями. Большой
    сайт (магазин на десятки тысяч страниц): лента событий «появилась / выпала» от новых к
    старым до прошлого прогона (в первый раз — до выхода первой статьи), статус каждой статьи
    помним в data/index_state/<key>.json. Прошлые дни восстанавливаем той же лентой; чего не
    восстановить — из сохранённых срезов, иначе пусто, а не ноль."""
    paths = {_norm_path(u): d for u, d in arts.items()}
    if not cfg.get("yw"):
        return _none("сайт не подтверждён в Вебмастере")
    if not use_api:
        return _none("сбор без сети")
    h = wm_host(cfg)
    if not h:
        return _none("нет токена Вебмастера (YANDEX_WEBMASTER_TOKEN в .env завода)"
                     if not tok(cfg, "YANDEX_WEBMASTER_TOKEN") else "сайта нет в этом аккаунте Вебмастера")
    token, uid, host = h
    base = "/user/%s/hosts/%s/search-urls/" % (uid, host)
    head = _wm_get(token, base + "in-search/samples/?offset=0&limit=1")
    if head is None:
        return _none("Вебмастер не отдал страницы в поиске")
    st = state.get("ya") or {}
    known = st.get("urls") or {}
    daily = st.get("daily") or {}
    need_from = (dt.date.fromisoformat(days[0]) - dt.timedelta(days=1)).isoformat()
    pubs = [d for d in paths.values() if d]
    first_pub = min(pubs) if pubs else need_from
    big = (head.get("count") or 0) > INDEX_FULL_SCAN_MAX
    if big:
        stop_at = (dt.date.fromisoformat(st.get("cursor") or first_pub) - dt.timedelta(days=1)).isoformat()
    else:
        stop_at = need_from
    walked = _wm_walk(token, base + "events/samples/", stop=lambda e: (_as_date(e.get("event_date")) or "") < stop_at)
    if walked is None:
        return _none("Вебмастер не отдал ленту событий индекса")
    events, complete = walked
    ev = {}                                   # путь → [(дата, в поиске после события)], от новых к старым
    for e in events:
        p = _norm_path(e.get("url"))
        if p in paths:
            ev.setdefault(p, []).append((_as_date(e.get("event_date")) or "", e.get("event") == "APPEARED_IN_SEARCH"))
    if big:
        cur = {p: (ev[p][0][1] if p in ev else bool(known.get(p))) for p in paths}
    else:
        listed = _wm_walk(token, base + "in-search/samples/")
        if listed is None or not listed[1]:
            return _none("Вебмастер не отдал страницы в поиске")
        in_search = {_norm_path(x.get("url")) for x in listed[0]}
        cur = {p: p in in_search for p in paths}
    # с какого дня ленты хватает, чтобы откатить все события после него
    floor = stop_at if complete else (min((_as_date(e.get("event_date")) or "9999") for e in events) if events else stop_at)

    def at(d):
        n = 0
        for p, now_in in cur.items():
            pub = paths.get(p)
            if pub and d < pub:
                continue
            after = [x for x in ev.get(p, ()) if x[0] > d]
            n += (not after[-1][1]) if after else now_in
        return n

    t = days[-1]
    series = []
    for d in [need_from] + days:
        if d >= floor or d < first_pub:
            v = at(d)
            daily[d] = v
        else:
            v = daily.get(d)
        series.append(v)
    prev, series = series[0], series[1:]
    now = series[-1]
    newest = _as_date(events[0].get("event_date")) if events else None
    state["ya"] = {"urls": {p: v for p, v in cur.items() if v},
                   "daily": {d: v for d, v in daily.items() if d >= _shift([t], -90)[0]},
                   "cursor": max(filter(None, [newest, st.get("cursor")]), default=None)}
    first_val = next((v for v in series if v is not None), None)
    base_val = prev if prev is not None else first_val
    return {"source": "yandex_webmaster", "scope": "factory", "series": series, "now": now,
            "of": len(paths), "delta_30d": (now - base_val) if (now is not None and base_val is not None) else None,
            "last_update": newest, "note": "статьи завода в поиске Яндекса: %d из %d" % (now or 0, len(paths))}


def _seed_google_cache(cfg, cache):
    """Свежие ответы Google из командного центра самой установки (завод 1.27.11+), если они
    новее наших: та же проверка тех же адресов — квоту второй раз не тратим."""
    root = cfg.get("_root")
    if not root:
        return
    try:
        with open(os.path.join(root, FACTORY_INDEX_STATE), encoding="utf-8") as f:
            theirs = (json.load(f) or {}).get("google") or {}
    except (OSError, ValueError, AttributeError):
        return
    if not isinstance(theirs, dict):
        return
    for u, c in theirs.items():
        at = _as_date(c.get("at")) if isinstance(c, dict) and c.get("v") else None
        if at and at > ((cache.get(u) or {}).get("at") or ""):
            cache[u] = {"v": c["v"], "at": at}


def ring_prepare(cfg, arts, ix, days, state, inspect=None):
    """Первая половина круга: Яндекс уже посчитан (ix.now), для Google — ключ, ресурс Search
    Console, адреса статей, кэш и список «проверить сегодня». Сами проверки — потом, общей
    очередью всех сайтов (finish_google). Ключа нет — круг сразу готов с пояснением.
    inspect — подмена проверки Google (тесты): без сети, ключей и ресурса."""
    import gindex  # noqa: WPS433 — рядом со сборщиком
    of = len(arts)
    ya, ya_note = (ix.get("now"), None) if ix.get("source") != "none" else (None, ix.get("note"))
    ring = {"of": of, "unit": "статей", "ya": ya, "ya_note": ya_note,
            "go": None, "go_checked": None, "go_note": None}
    job = {"key": cfg.get("key"), "ring": ring, "state": state, "days": days, "of": of,
           "urls": None, "cache": {}, "todo": [], "inspect": None, "failed": 0}
    try:
        root = cfg.get("_root") or HERE
        token = gindex.token(lambda n: tok(cfg, n), os.path.join(root, "engine", "seo-agent")) if not inspect else ""
        prop = gindex.site_property(token, cfg["domain"], tok(cfg, "GSC_SITE_URL")) if not inspect else "test"
        if not prop:
            raise gindex.NoAccess("сайта нет в этом аккаунте Search Console (или GSC_SITE_URL указан неверно)")
        urls = sorted(arts, key=lambda u: arts[u] or "")
        form = gindex.url_form(urls[-1]) if not inspect else (lambda u: u)
        urls = [form(u) for u in urls]
        cache = state.get("google") or {}
        if not inspect:
            _seed_google_cache(cfg, cache)
        job.update(urls=urls, cache=cache, todo=gindex.due(urls, cache, dt.date.fromisoformat(days[-1])),
                   inspect=inspect or (lambda u, t=token, p=prop: gindex.inspect_url(t, p, u)))
    except gindex.NoAccess as e:
        ring["go_note"] = str(e)
    return job


def ring_finish(job):
    """Вторая половина круга: после проверок — сколько статей в индексе Google, пояснение
    «проверил N из M», точка дня для линии Google. Пишет в job["ring"] и job["state"]."""
    import gindex  # noqa: WPS433
    ring, state, of, days = job["ring"], job["state"], job["of"], job["days"]
    t = days[-1]
    go = go_checked = None
    if job.get("urls") is not None:
        urls, cache = job["urls"], job["cache"]
        go, go_checked = gindex.count(urls, cache)
        keep = set(urls)
        state["google"] = {u: v for u, v in cache.items() if u in keep}
        if job.get("failed") and not go_checked:
            go, ring["go_note"] = None, "Search Console не ответил по %d статьям" % job["failed"]
        elif go_checked < of:
            ring["go_note"] = "Google проверил %d из %d — остальные проверим в следующие дни" % (go_checked, of)
    ring["go"], ring["go_checked"] = go, go_checked
    gdaily = state.get("gdaily") or {}
    if go is not None and go_checked == of:
        gdaily[t] = go
    state["gdaily"] = {d: v for d, v in gdaily.items() if d >= _shift([t], -90)[0]}
    ring["go_series"] = [state["gdaily"].get(d) for d in days]
    return ring


def build_ring(cfg, arts, ix, days, state, inspect=None, budget_s=None):
    """Круг одного сайта целиком: из всех статей завода — в Яндексе (ix.now) и в Google."""
    import gindex  # noqa: WPS433
    job = ring_prepare(cfg, arts, ix, days, state, inspect)
    if job["todo"]:
        gindex.run([job], dt.date.fromisoformat(days[-1]), budget_s)
    return ring_finish(job)


def finish_google(budget_s=None):
    """Проверки Google всех сайтов этой сборки — одной очередью вперемешку и под одним
    потолком времени (gindex.run), потом круги и память сайтов. → строка для журнала сборки."""
    import gindex  # noqa: WPS433
    jobs, _G_PENDING[:] = list(_G_PENDING), []
    if not jobs:
        return None
    t0 = dt.datetime.now()
    todo = sum(len(j["todo"]) for j in jobs)
    try:
        done = gindex.run([j for j in jobs if j["todo"]], dt.date.fromisoformat(jobs[0]["days"][-1]), budget_s)
    except Exception as e:  # noqa: BLE001 — круг не должен ронять сборку
        done = 0
        for j in jobs:
            j["ring"]["go_note"] = "проверка Google упала: %s" % type(e).__name__
    for j in jobs:
        try:
            ring_finish(j)
        except Exception as e:  # noqa: BLE001
            j["ring"].clear()
            j["ring"]["note"] = "круг индекса не посчитался: %s" % type(e).__name__
        try:
            j["state"]["updated"] = now_iso()
            _save_state(j["key"], j["state"])
        except OSError:
            pass
    sec = (dt.datetime.now() - t0).total_seconds()
    return "Google: проверено %d из %d адресов к проверке по %d %s за %.0f с" % (
        done, todo, len(jobs), "сайту" if len(jobs) % 10 == 1 and len(jobs) % 100 != 11 else "сайтам", sec)


def build_index(cfg, days, use_api):
    """Индекс: у установки с журналом статей — статьи завода в Яндексе и Google (круг),
    иначе страниц сайта в индексе Яндекса, как раньше. Проверки Google копятся в
    _G_PENDING и идут после сбора всех сайтов (finish_google в main)."""
    arts = factory_articles(cfg)
    if not arts:
        return build_index_site(cfg, days, use_api)
    key = cfg.get("key")
    state = _load_state(key)
    ix = build_index_articles(cfg, arts, days, use_api, state)
    if not use_api:
        return ix
    try:
        job = ring_prepare(cfg, arts, ix, days, state)
        ix = dict(ix, ring=job["ring"])
        _G_PENDING.append(job)
    except Exception as e:  # noqa: BLE001 — круг не должен ронять командный центр
        ix = dict(ix, ring={"note": "круг индекса не посчитался: %s" % type(e).__name__})
        state["updated"] = now_iso()
        try:
            _save_state(key, state)
        except OSError:
            pass
    return ix


# ─── заявки ─────────────────────────────────────────────────────────────────
def _count_jsonl(lines):
    by = {}
    for ln in lines:
        try:
            obj = json.loads(ln)
        except ValueError:
            continue
        raw = next((obj.get(k) for k in ("timestamp", "ts", "created_at", "createdAt", "date", "at") if obj.get(k)), None)
        d = _as_date_local(raw) if raw else None
        if d:
            by[d] = by.get(d, 0) + 1
    return by


def leads_local_jsonl(spec, days, cfg):
    try:
        with open(_x(spec["path"]), encoding="utf-8") as f:
            return _count_jsonl(f)
    except OSError:
        return None


def leads_jsonl(spec, days, cfg):
    """jsonl с заявками на сервере — по SSH (ключ должен пускать без пароля)."""
    res = _ssh(spec["host"], "cat %s 2>/dev/null" % spec["path"])
    if res.returncode != 0 and not res.stdout.strip():
        return None
    return _count_jsonl(res.stdout.splitlines())


def leads_metrika_goal(spec, days, cfg):
    """Форм нет или заявки не пишутся — считаем достижения целей Метрики."""
    token = tok(cfg, "YANDEX_METRIKA_TOKEN", "METRIKA_TOKEN")
    if not token:
        return None
    start = dt.date.fromisoformat(days[0]) - dt.timedelta(days=DAYS)
    goals = spec["goals"]
    try:
        resp = metrika_query(token, {"ids": spec.get("counter") or cfg.get("metrika"),
                                     "metrics": ",".join("ym:s:goal%sreaches" % g for g in goals),
                                     "dimensions": "ym:s:date", "date1": start.isoformat(),
                                     "date2": days[-1], "limit": 200, "accuracy": "full"})
    except Exception:  # noqa: BLE001
        return None
    by = {}
    for row in resp.get("data", []):
        d = ((row.get("dimensions") or [{}])[0] or {}).get("name")
        if d:
            by[d] = int(round(sum(v or 0 for v in (row.get("metrics") or []))))
    return by


def leads_pg(spec, days, cfg):
    """Postgres в docker на сервере: одна колонка времени заявки."""
    start = (dt.date.fromisoformat(days[0]) - dt.timedelta(days=DAYS)).isoformat()
    col = spec.get("col", "created_at")
    sql = ("SELECT (%s AT TIME ZONE '%s')::date, count(*) FROM %s WHERE %s >= '%s' %s GROUP BY 1"
           % (col, spec.get("tz", "Europe/Moscow"), spec["table"], col, start,
              ("AND " + spec["where"]) if spec.get("where") else ""))
    cmd = "docker exec %s psql -U %s -d %s -t -A -F'|' -c \"%s\"" % (spec["container"], spec["user"], spec["db"], sql)
    res = _ssh(spec["host"], cmd)
    if res.returncode != 0:
        return None
    by = {}
    for ln in res.stdout.splitlines():
        if "|" in ln:
            d, n = ln.split("|", 1)
            try:
                by[d.strip()[:10]] = int(n)
            except ValueError:
                continue
    return by


_SQLITE_DAILY = r'''
import sqlite3, sys, datetime as dt
path, table, col, since = sys.argv[1:5]
con = sqlite3.connect("file:%s?mode=ro" % path, uri=True)
for (ts,) in con.execute("SELECT %s FROM %s WHERE %s >= ?" % (col, table, col), (since,)):
    try:
        t = dt.datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
        if t.tzinfo is None:
            t = t.replace(tzinfo=dt.timezone.utc)
        print(t.astimezone(dt.timezone(dt.timedelta(hours=3))).date().isoformat())
    except ValueError:
        pass
'''


def leads_ssh_sqlite(spec, days, cfg):
    """SQLite на сервере, только чтение: по одной дате на заявку."""
    since = (dt.date.fromisoformat(days[0]) - dt.timedelta(days=DAYS + 1)).isoformat()
    cmd = ["ssh"] + [_x(o) for o in (spec.get("ssh_opts") or [])] + [
        "-o", "BatchMode=yes", "-o", "ConnectTimeout=20", spec["host"],
        "python3 - %s %s %s %s" % (spec["path"], spec["table"], spec.get("col", "ts"), since)]
    res = None
    for _ in range(3):   # SSH к слабым серверам рвётся на рукопожатии — три попытки
        try:
            res = subprocess.run(cmd, input=_SQLITE_DAILY, capture_output=True, text=True, timeout=60)
        except Exception:  # noqa: BLE001
            res = None
        if res is not None and res.returncode == 0:
            break
    if res is None or res.returncode != 0:
        return None
    by = {}
    for ln in res.stdout.split():
        if _DATE_RE.match(ln):
            by[ln] = by.get(ln, 0) + 1
    return by


LEAD_READERS = {"local_jsonl": leads_local_jsonl, "jsonl": leads_jsonl, "metrika_goal": leads_metrika_goal,
                "pg": leads_pg, "ssh_sqlite": leads_ssh_sqlite}


def build_leads(cfg, days, use_api):
    spec = cfg.get("leads")
    if not spec:
        return _none(cfg.get("leads_note") or "заявки не подключены (sites.py → leads)")
    kind = spec.get("kind")
    if kind not in LEAD_READERS:
        return _none("неизвестный источник заявок: %s" % kind)
    if kind != "local_jsonl" and not use_api:
        return _none("сбор без сети")
    try:
        by = LEAD_READERS[kind](spec, days, cfg)
    except Exception as e:  # noqa: BLE001
        return _none("хранилище заявок не ответило: %s" % type(e).__name__)
    if by is None:
        return _none("хранилище заявок не ответило")
    prev_days = _shift(days, -DAYS)
    return {"source": kind, "series": [by.get(d, 0) for d in days],
            "d30": sum(by.get(d, 0) for d in days), "prev_d30": sum(by.get(d, 0) for d in prev_days),
            "d7": sum(by.get(d, 0) for d in days[-7:]), "note": spec.get("note")}


def _factory_py(root):
    """Питон установки: venv-python (Mac/Linux) или .venv\\Scripts\\python.exe (Windows)."""
    for rel in ("venv-python", os.path.join(".venv", "Scripts", "python.exe"), os.path.join(".venv", "bin", "python3")):
        path = os.path.join(root, rel)
        if os.path.exists(path):
            return path
    return None


def _factory_json(root, args, timeout=90):
    py = _factory_py(root)
    if not py:
        return None
    try:
        r = subprocess.run([py, "engine/seo-agent/orchestrator.py", *args], cwd=root, capture_output=True,
                           text=True, timeout=timeout, encoding="utf-8", errors="replace",
                           env=dict(os.environ, PYTHONUTF8="1", PYTHONIOENCODING="utf-8"))
        return json.loads(r.stdout)
    except Exception:  # noqa: BLE001
        return None


def build_settings(cfg):
    """Опции завода (с версии 1.24): текущие значения и варианты. Командный центр
    участника — файл без сервера, поэтому менять — командой (кнопка копирует её) или
    кнопками «⚙️ Настройки» в боте отчётов."""
    root = cfg.get("_root")
    if not root or not os.path.exists(os.path.join(root, "engine", "seo-agent", "settings_door.py")):
        return {"note": "опции кнопками — с версии завода 1.24 (скажи агенту «обнови завод»)"}
    options = _factory_json(root, ["settings", "--json"])
    if not isinstance(options, list):
        return {"note": "опции не прочитались"}
    modules = []
    try:
        with open(os.path.join(root, "automation", "webapp", "catalog.json"), encoding="utf-8") as f:
            modules = [{"id": m.get("id"), "title": m.get("title")} for m in json.load(f).get("modules") or []]
    except (OSError, ValueError):
        pass
    keep = ("id", "module", "title", "value", "label", "what", "note", "free")
    prefix = ("venv-python.bat engine\\seo-agent\\orchestrator.py" if sys.platform == "win32"
              else "./venv-python engine/seo-agent/orchestrator.py")
    return {"modules": modules, "cmd": prefix,
            "options": [{**{k: o.get(k) for k in keep},
                         "values": [{k: v.get(k) for k in ("value", "label", "missing")}
                                    for v in o.get("values") or []]} for o in options]}


def build_spend(cfg):
    """Расход на статью за 30 дней (с версии 1.25): в среднем, по моделям, итог."""
    root = cfg.get("_root")
    if not root or not os.path.exists(os.path.join(root, "engine", "seo-agent", "spend.py")):
        return {"note": "расход на статью — с версии завода 1.25"}
    data = _factory_json(root, ["spend", "--json", "--days", "30"], timeout=60)
    return data if isinstance(data, dict) else {"note": "расход не прочитался"}


# ─── сборка ─────────────────────────────────────────────────────────────────
# ─── план по договору заказчика ─────────────────────────────────────────────
# «С какой даты подключили завод, к какому числу сдать 100 статей, сколько сдано в текущем
# периоде и сколько в день надо, чтобы не отставать» — зелёный / жёлтый / красный.
# Та же логика, что в командном центре Кости. Пороги — в днях ровного графика
# (100 статей за 30 дней ≈ 3,3 статьи в день):
CONTRACT_OK_DAYS = 1     # отстаём не больше чем на день графика — «попадаем» (зелёный)
CONTRACT_WARN_DAYS = 3   # до трёх дней — «чуть отстаём» (жёлтый), больше — красный


def _add_months(d, n):
    y, m = divmod(d.month - 1 + n, 12)
    y += d.year
    m += 1
    last = (dt.date(y + (m == 12), m % 12 + 1, 1) - dt.timedelta(days=1)).day
    return dt.date(y, m, min(d.day, last))


def _current_plan(cfg):
    hist = sorted(cfg.get("plan_history") or [])
    t = today().isoformat()
    cur = float(cfg.get("plan") or 0)
    for since, p in hist:
        if since <= t:
            cur = float(p)
    return cur


def contract_dates(cfg):
    """Даты статей завода для договора: журнал завода (только его статьи, старый блог не
    считается), а нет журнала — даты публикаций из pubs. Возвращает (даты, откуда)."""
    arts = factory_articles(cfg)
    if arts:
        return [d for d in arts.values() if d], "журнал завода"
    if cfg.get("_pub_dates") is not None:   # пустой список — источник есть, статей ещё нет
        return list(cfg["_pub_dates"]), "даты публикаций"
    return None, None


def build_contract(cfg, today_iso=None):
    """Текущий период договора: статей сдано из нормы, срок, нужный темп и цвет.
    Период — месяц от дня старта (contract.start в sites.py, иначе первая статья завода).
    Цвет — худшее из двух: где мы против ровного графика на сегодня и что выйдет к сроку
    нынешним темпом."""
    spec = cfg.get("contract")
    if not spec:
        return None
    target = int(spec.get("articles") or 100)
    raw, source = contract_dates(cfg)
    if raw is None:
        return {"state": "none", "target": target, "note": "нет списка статей завода"}
    dates = sorted(dt.date.fromisoformat(d[:10]) for d in raw if d)
    t = dt.date.fromisoformat(today_iso) if today_iso else today()
    start = dt.date.fromisoformat(spec["start"]) if spec.get("start") else (dates[0] if dates else None)
    if not start or start > t:
        return {"state": "idle", "target": target, "start": start.isoformat() if start else None,
                "note": "не запущен — отсчёт с первой статьи" if not start else "старт %s" % start.isoformat()}
    # first_end — последний день первого периода, если он не месяц; дальше месяцы от следующего дня
    fe = dt.date.fromisoformat(spec["first_end"]) + dt.timedelta(days=1) if spec.get("first_end") else None

    def bound(n):
        if n <= 0:
            return start
        return _add_months(fe, n - 1) if fe else _add_months(start, n)

    k = 0
    while bound(k + 1) <= t:
        k += 1
    ps, pe = bound(k), bound(k + 1)

    def count(a, b, first):
        # вышедшие до старта (стартовые статьи, пробный день) — в первый период, только если
        # так договорились (include_before_start: True); по умолчанию считаем строго от старта
        return sum(1 for d in dates if d < b and d <= t and (d >= a or (first and spec.get("include_before_start", False))))

    done = count(ps, pe, k == 0)
    prev = None
    if k > 0:
        pps = bound(k - 1)
        prev = {"from": pps.isoformat(), "to": (ps - dt.timedelta(days=1)).isoformat(),
                "done": count(pps, ps, k - 1 == 0)}
    total_days = (pe - ps).days
    left = (pe - t).days                          # с сегодняшним днём
    expected = target * (t - ps).days / total_days  # ровный график на начало сегодняшнего дня
    base = target / total_days
    remaining = max(0, target - done)
    today_n = sum(1 for d in dates if d == t)
    plan = _current_plan(cfg)
    # сегодняшний выпуск уже прошёл — нужный темп считаем на оставшиеся дни после сегодня
    need_days = left - 1 if plan and today_n >= plan and left > 1 else left
    need = remaining / need_days if need_days else float(remaining)
    # к сроку нынешним темпом: сегодня ещё выйдет недостающее до плана дня, дальше — план в день
    forecast = done + max(0.0, plan - today_n) + plan * (left - 1)
    win = min(7, (t - start).days)
    pace7 = round(sum(1 for d in dates if t - dt.timedelta(days=win) <= d < t) / win, 2) if win else None

    def level(days_behind):
        return "ok" if days_behind <= CONTRACT_OK_DAYS else ("warn" if days_behind <= CONTRACT_WARN_DAYS else "bad")

    lag_state = level((expected - done) / base) if remaining else "ok"
    fc_state = level((target - forecast) / base) if remaining else "ok"
    if fc_state == "ok" and remaining and forecast < target:
        fc_state = "warn"
    rank = {"ok": 0, "warn": 1, "bad": 2}
    state = max(lag_state, fc_state, key=rank.get)
    return {
        "state": state, "lag_state": lag_state, "forecast_state": fc_state,
        "target": target, "done": done, "remaining": remaining, "source": source,
        "start": start.isoformat(), "period": k + 1,
        "from": ps.isoformat(), "to": (pe - dt.timedelta(days=1)).isoformat(),
        "days_total": total_days, "days_left": left,
        "expected": round(expected, 1), "lag": round(expected - done, 1),
        "need_per_day": round(need, 2), "base_per_day": round(base, 2),
        "plan_per_day": plan, "pace_7d": pace7, "today": today_n, "forecast": round(forecast),
        "prev": prev,
    }


# ─── Ссылки сайта: карта сайта по группам — для бота-индексатора и переобхода ────────
# Перенос из завода 1.46 (engine/komcentr/sitelinks.py — тот же файл рядом со сборщиком).
# Карту читает сам пак, без моделей и без команды завода: работает и с заводами старше 1.46.
# Кэш — data/links/<key>.json, раз в сутки; в папку завода пак ничего не пишет.
LINKS_DIR = os.path.join(HERE, "data", "links")
_GENERIC_DIRS = {"", ".", "content", "src", "data", "pages", "app"}


def _sitelinks():
    if HERE not in sys.path:
        sys.path.insert(0, HERE)
    import sitelinks  # noqa: WPS433 — рядом со сборщиком
    return sitelinks


def links_knowledge(cfg):
    """Что завод знает о своих адресах: раздел статей (stack.blog_url_prefix), журнал выпуска
    (factory_articles), реестр ключей seo/keymap.json (blog → статья, commercial/specialty
    с коммерческим intent → продающая), слаги файлов статей. Ничего нет — дальше решают шаблоны адреса."""
    sl = _sitelinks()
    root = cfg.get("_root")
    conf = read_site_config(os.path.join(root, "site.config.yml")) if root else {}
    prefix = conf.get("stack.blog_url_prefix")
    prefix = "blog" if prefix is None else str(prefix).strip().strip("/")
    prefixes = [prefix] if prefix else []
    cdir = str(conf.get("stack.content_dir") or "").strip().replace("\\", "/").rstrip("/")
    if cdir and cdir.rsplit("/", 1)[-1].lower() not in _GENERIC_DIRS and prefix:
        prefixes.append(cdir.rsplit("/", 1)[-1])
    try:
        articles = dict(factory_articles(cfg) or {})
    except Exception:  # noqa: BLE001
        articles = {}
    commercial = []
    if root:
        repo = conf.get("stack.repo_path") or "."
        repo = repo if os.path.isabs(_x(repo)) else os.path.normpath(os.path.join(root, repo))
        try:
            with open(os.path.join(_x(repo), "seo", "keymap.json"), encoding="utf-8") as f:
                km = json.load(f)
            for e in km if isinstance(km, list) else (km.get("entries") or []):
                if not isinstance(e, dict) or not e.get("ref"):
                    continue
                t = str(e.get("type") or "").lower()
                info = str(e.get("intent") or "").lower() in ("informational", "info")
                if t == "blog":
                    articles.setdefault(str(e["ref"]), None)
                # commercial с intent informational — догадка коммерческого слоя (у ЭспаДента так стоят
                # 139 постов старого блога клиники): не решаем по ней, дальше — карта постов и шаблоны.
                elif t in ("commercial", "specialty") and not info:
                    commercial.append(str(e["ref"]))
        except (OSError, ValueError, AttributeError):
            pass
    slugs = set()
    for g in (cfg.get("pubs") or {}).get("globs") or []:
        for f in glob.glob(_x(g)):
            stem = os.path.splitext(os.path.basename(f))[0].lower()
            slugs.add(os.path.basename(os.path.dirname(f)).lower() if stem == "index" else stem)
    return sl.Knowledge(prefixes=prefixes, articles=articles, slugs=slugs, commercial=commercial,
                        root_articles=not prefix), conf


def build_links(cfg, use_api):
    """Блок «Ссылки сайта»: коммерческие, статьи, прочее и новые за 7 дней. Сбой — словами."""
    try:
        sl = _sitelinks()
        kn, conf = links_knowledge(cfg)
        hint = str(conf.get("stack.sitemap_url") or "").strip()
        hint = hint if hint.startswith(("http://", "https://")) and "example" not in hint else ""
        key = re.sub(r"[^A-Za-z0-9_.-]+", "-", str(cfg.get("key") or "site"))
        res = sl.collect(cfg.get("url") or "", kn, os.path.join(LINKS_DIR, key + ".json"), hint=hint,
                         network=use_api)
    except Exception as e:  # noqa: BLE001
        return _none("список ссылок не собрался: %s" % type(e).__name__)
    root = cfg.get("_root")
    if res.get("source") != "none":
        res["prefixes"] = kn.prefixes
        agent = os.path.join(root, "engine", "seo-agent") if root else ""
        res["recrawl"] = bool(agent and os.path.exists(os.path.join(agent, "modules", "browser_recrawl.py")))
        # команда `ssylki` — с завода 1.46; у старых заводов подсказку про терминал не показываем
        res["cli"] = bool(root and os.path.exists(os.path.join(root, "engine", "komcentr", "sitelinks.py")))
    return res


def build_site(cfg, days, latest, use_api):
    cfg = dict(cfg, _use_api=use_api)
    status = build_status(cfg)
    if status["status"] == "paused" and cfg.get("paused_since"):
        cfg["_paused_since"] = cfg["paused_since"]
    pubs = build_pubs(cfg, days, use_api)
    if status["status"] == "unknown":
        # Задач завода на этом компьютере нет (он в GitHub Actions, на сервере или старой
        # версии) — «работает» решаем по факту: были ли статьи за последние три дня.
        fresh = isinstance(pubs, dict) and pubs.get("last_date") and \
            pubs["last_date"] >= (today() - dt.timedelta(days=3)).isoformat()
        status["status"] = "active" if fresh else "paused"
        status["unseen"] = True
    queue = build_queue(cfg, use_api)
    # здоровье сайта только для работающих — паузу не проверяем, там сайт может стоять осознанно
    health = build_health(cfg.get("url"), use_api) if status["status"] == "active" else _none("сайт на паузе")
    errors = build_errors(cfg, status, pubs, queue, health)
    paused = status["status"] == "paused"
    paused_note = cfg.get("paused_note")
    if paused and not paused_note:
        paused_note = ("задачи завода на этом компьютере не найдены, свежих статей нет"
                       if status.get("unseen") else "задача публикации выключена")
    return {
        "key": cfg["key"], "name": cfg["name"], "domain": cfg["domain"], "url": cfg.get("url"),
        "health": health,
        "role": cfg.get("role"), "rank": cfg.get("rank"),
        "client": bool(cfg.get("client")),
        "contract": build_contract(cfg) if cfg.get("client") else None,
        "status": status["status"],
        "status_by": "публикации" if status.get("unseen") else "задачи",
        "paused_since": cfg.get("paused_since") if paused else None,
        "paused_note": paused_note if paused else None,
        "schedule": status["schedule"],
        "jobs": [{k: j.get(k) for k in ("label", "task", "loaded", "code", "when")} for j in status["jobs"]],
        "version": build_version(cfg, latest),
        "plan": {"per_day": cfg.get("plan") or 0, "note": cfg.get("plan_note")},
        "pubs": pubs, "queue": queue, "errors": errors,
        "traffic": build_traffic(cfg, days, use_api),
        "index": build_index(cfg, days, use_api),
        "leads": build_leads(cfg, days, use_api),
        "panel": cfg.get("panel"),
        "settings": build_settings(cfg),
        "spend": build_spend(cfg),
        "links": build_links(cfg, use_api),
    }


def render_html(data, out=OUT_HTML):
    """Данные вшиваются в страницу: она открывается двойным кликом, без сервера."""
    with open(TEMPLATE, encoding="utf-8") as f:
        tpl = f.read()
    blob = json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
    marker = "/*__FLEET_DATA__*/null"
    if marker not in tpl:
        raise SystemExit("в template.html нет метки %s — шаблон испорчен" % marker)
    tmp = out + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(tpl.replace(marker, blob, 1))
    os.replace(tmp, out)


def write_json(data, path=OUT_JSON):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, path)


def load_sites():
    try:
        import sites  # noqa: WPS433
    except ImportError as e:
        raise SystemExit("нет sites.py рядом со сборщиком (%s). Запусти python3 build.py --find" % e)
    rows = getattr(sites, "SITES", None)
    if not rows:
        raise SystemExit("в sites.py пустой список SITES. Запусти python3 build.py --find — "
                         "он найдёт установки завода и подскажет, что вписать")
    return [autofill(c, i) for i, c in enumerate(rows, 1)]


def demo():
    """Демо-данные с датами, сдвинутыми на сегодня: страница выглядит живой."""
    with open(DEMO_JSON, encoding="utf-8") as f:
        data = json.load(f)
    days = day_list(today(), len(data["days"]))
    shift = (dt.date.fromisoformat(days[-1]) - dt.date.fromisoformat(data["days"][-1])).days

    def mv(v):
        if isinstance(v, str) and _DATE_RE.match(v):
            d = dt.date.fromisoformat(v[:10]) + dt.timedelta(days=shift)
            return d.isoformat() + v[10:]
        if isinstance(v, dict):
            return {k: mv(x) for k, x in v.items()}
        if isinstance(v, list):
            return [mv(x) for x in v]
        return v

    data = mv(data)
    data["days"] = days
    data["generated_at"] = dt.datetime.now(TZ).isoformat(timespec="seconds")
    data["demo"] = True
    render_html(data)
    print("Демо собрано: %s — открой двойным кликом" % OUT_HTML)


# ─── поиск установок завода на этом компьютере ──────────────────────────────
SKIP_DIRS = {"node_modules", ".git", ".venv", "venv", "__pycache__", "Library", "AppData", ".cache",
             ".npm", ".Trash", "Applications", "Movies", "Music", "Pictures", ".next", "dist", "build",
             "site-packages", ".local", ".cargo", ".rustup", "go", "OneDrive"}


def is_install(path):
    return (os.path.isfile(os.path.join(path, "VERSION"))
            and os.path.isfile(os.path.join(path, "site.config.yml"))
            and os.path.isdir(os.path.join(path, "engine")))


def find_installs(roots=None, max_depth=5):
    roots = roots or [os.path.expanduser("~")]
    found = []
    for base in roots:
        base = os.path.abspath(_x(base))
        for cur, dirs, _files in os.walk(base):
            depth = cur[len(base):].count(os.sep)
            if is_install(cur):
                found.append(cur)
                dirs[:] = []
                continue
            if depth >= max_depth:
                dirs[:] = []
                continue
            dirs[:] = [d for d in dirs if d not in SKIP_DIRS and not d.startswith(".")]
    return sorted(set(found))


def cmd_find(argv):
    roots = [a for a in argv if not a.startswith("--")] or None
    print("Ищу установки SEO-завода (папки с VERSION + site.config.yml + engine/)…")
    found = find_installs(roots)
    if not found:
        print("Не нашёл. Скажи агенту, где лежит папка завода, или запусти: python3 build.py --find <папка>")
        return
    rows = []
    for p in found:
        c = read_site_config(os.path.join(p, "site.config.yml"))
        dom = str(c.get("site.domain") or "")
        ver = read_version(p) or "?"
        plan = c.get("content_factory.articles_per_day") or "?"
        blank = dom in ("", "example.com")
        backup = bool(re.search(r"\.(bak|backup|old)\b|[-_](bak|backup)\b", os.path.basename(p), re.I))
        auto = automation(p)
        st = "?"
        if auto:
            s = auto[0]
            st = "задач включено %s из %s" % (s.get("active"), s.get("prepared"))
        why = ("  ← не настроена (пример из коробки), пропусти" if blank else
               "  ← похоже на резервную копию, пропусти" if backup else "")
        print("\n• %s\n    домен: %s · пакет v%s · план %s/день · %s%s" % (p, dom or "—", ver, plan, st, why))
        if not why:
            rows.append((p, dom))
    if rows:
        home = os.path.expanduser("~")
        print("\nЧто вписать в sites.py (остальное сборщик возьмёт у завода сам):\n")
        print("SITES = [")
        for p, dom in rows:
            shown = p.replace(home, "~", 1) if p.startswith(home) else p
            print('    {"factory": %s},   # %s' % (json.dumps(shown, ensure_ascii=False), dom))
        print("]")


def main():
    argv = sys.argv[1:]
    if "--find" in argv:
        return cmd_find([a for a in argv if a != "--find"])
    if "--demo" in argv:
        return demo()
    use_api = "--no-api" not in argv
    only = [a for a in argv if not a.startswith("--")]
    days = day_list(today(), DAYS)
    fleet = load_sites()
    keys = [c["key"] for c in fleet]
    dup = sorted({k for k in keys if keys.count(k) > 1})
    if dup:
        raise SystemExit("одинаковые key у сайтов: %s — задай им разные key в sites.py" % ", ".join(dup))
    latest = latest_version(use_api, [read_version(c.get("_root")) for c in fleet])
    todo = [c for c in fleet if not only or c["key"] in only]

    prev = {}
    if only and os.path.exists(OUT_JSON):
        try:
            with open(OUT_JSON, encoding="utf-8") as f:
                prev = {s["key"]: s for s in json.load(f).get("sites", [])}
        except (OSError, ValueError):
            prev = {}

    sites = []
    for cfg in todo:
        print("  → %-22s" % cfg["key"][:22], end="", flush=True)
        try:
            s = build_site(cfg, days, latest, use_api)
        except Exception as e:  # noqa: BLE001 — один сломанный сайт не роняет остальные
            print(" ✗ %s: %s" % (type(e).__name__, e))
            continue
        sites.append(s)
        e = s["errors"]
        print(" %-7s v%-8s выпуск 7д=%-4s сбоев=%s предупр=%s" % (
            s["status"], (s["version"] or {}).get("value", "—"), (s["pubs"] or {}).get("d7", "—"),
            e["errors"], e["warns"]))
        for blk in ("pubs", "queue", "traffic", "index", "leads", "links"):
            b = s.get(blk) or {}
            if b.get("source") == "none":
                print("       %-8s не подключено: %s" % (blk, b.get("note")))
    # индекс Google по статьям: проверки всех сайтов разом, одной очередью и одним потолком
    # времени — после сбора, чтобы большой сайт не съел время остальных
    g = finish_google()
    if g:
        print("  " + g)
    for s in sites:
        rg = (s.get("index") or {}).get("ring") or {}
        if rg.get("of") and rg.get("go") is None and rg.get("go_note"):
            print("  → %-22s Google не подключён: %s" % (s["key"][:22], rg["go_note"]))
    if only:
        merged = {k: v for k, v in prev.items() if k not in {s["key"] for s in sites}}
        merged.update({s["key"]: s for s in sites})
        sites = [merged[k] for k in keys if k in merged]

    out = {"schema": "ops-fleet/1", "generated_at": dt.datetime.now(TZ).isoformat(timespec="seconds"),
           "days": days, "latest_version": latest, "sites": sites}
    write_json(out)
    render_html(out)
    n = len(sites)
    word = "сайт" if n % 10 == 1 and n % 100 != 11 else (
        "сайта" if 2 <= n % 10 <= 4 and not 12 <= n % 100 <= 14 else "сайтов")
    print("Готово: %s (%d %s)" % (OUT_HTML, n, word))


if __name__ == "__main__":
    main()
