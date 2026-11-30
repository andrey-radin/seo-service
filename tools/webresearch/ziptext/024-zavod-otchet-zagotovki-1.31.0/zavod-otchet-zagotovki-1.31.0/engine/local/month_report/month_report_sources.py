#!/usr/bin/env python3
"""
month_report_sources — цифры для месячного отчёта по сайту (orchestrator.py report, 1.31.0).

Каждый сборщик — fn(ctx, start, upto) → {блок: данные} или {}. Источник не ответил или
ключа нет — RuntimeError с причиной простыми словами: в отчёт такой блок не попадает, а
причина печатается в разделе «Чего нет в отчёте». Ноль вместо «не ответил» запрещён:
ноль выглядит как факт и врёт молча (Вебмастер молчит ≠ 0).

Главное правило — только статьи завода: журнал публикаций `topics_used.csv` (слаг один
раз). Старые и перенесённые статьи сайта в трафик, позиции, индекс и заявки не идут.

Источники — то, что у завода уже есть:
  статьи              content-factory/data/topics_used.csv (+ queue/ — готовые к выпуску)
  трафик, время,      Яндекс.Метрика: YANDEX_METRIKA_TOKEN + metrika.counter
  заявки
  индекс              Яндекс.Вебмастер + Search Console (тот же счёт, что в командном центре)
  позиции и           XMLRiver (XMLRIVER_USER/KEY): живая выдача Яндекса (регион site.region)
  нейроответы         и Google, место ИМЕННО этой статьи по её главному запросу
  семантика           topics_backlog.csv (частотность, план тем), снимки семантики, Вордстат

Блоки — та же схема, что у месячного отчёта абонентам (traffic_monthly, engagement, index,
positions, geo, leads_articles, semantics), поэтому отчёт выглядит одинаково.
"""
from __future__ import annotations

import concurrent.futures as cf
import csv
import datetime as dt
import io
import json
import os
import re
import socket
import ssl
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path

THIS_DIR = Path(__file__).resolve().parent


def _agent_dir() -> Path:
    """engine/seo-agent — и когда модуль в modules/, и когда он заготовкой в engine/local/month_report/."""
    for cand in (THIS_DIR.parent, THIS_DIR.parent.parent / "seo-agent"):
        if (cand / "orchestrator.py").exists() and (cand / "config.py").exists():
            return cand
    return THIS_DIR.parent


AGENT_DIR = _agent_dir()
if str(AGENT_DIR) not in sys.path:
    sys.path.insert(0, str(AGENT_DIR))

MONTHS_NOM = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь",
              "ноябрь", "декабрь"]
REGION_NAMES = {"225": "Россия", "213": "Москва", "2": "Санкт-Петербург", "1": "Москва и область",
                "10174": "Санкт-Петербург и область", "54": "Екатеринбург", "65": "Новосибирск",
                "43": "Казань", "47": "Нижний Новгород", "35": "Краснодар", "39": "Ростов-на-Дону",
                "66": "Омск", "51": "Самара", "172": "Уфа", "11": "Рязань", "16": "Ярославль",
                "62": "Красноярск", "75": "Владивосток", "193": "Воронеж", "38": "Волгоград",
                "149": "Беларусь", "159": "Казахстан", "187": "Украина"}
WEBMASTER_DOWN = "Яндекс.Вебмастер сейчас не отвечает — на серверах Яндекса сбои; посчитаем в следующем отчёте"
METRIKA_API = "https://api-metrika.yandex.net/stat/v1/data"
METRIKA_MGMT = "https://api-metrika.yandex.net/management/v1/counter/{id}/goals"
UA = {"User-Agent": "seo-factory-report/1.0 (+read-only API)"}
JOURNAL_OUT = {"published", "exported", "saved"}   # вышла: выложена / ушла в git сайта / файл записан
SERP_RUB_PER_CALL = 0.035                          # выдача XMLRiver с ai=1 (замер 03.09.2026)


class NoData(RuntimeError):
    """Источника нет или он не ответил — текст для владельца сайта."""


# ───────────────────────── контекст установки ─────────────────────────

@dataclass
class Ctx:
    root: Path
    domain: str
    base_url: str
    prefix: str                     # кусок адреса между доменом и слагом: "blog" | "articles" | ""
    suffix: str = "/"               # хвост адреса статьи: "/" | ".html" | ""
    site_name: str = ""
    counter: str = ""               # счётчик Метрики
    lr: str = "225"                 # регион Яндекса
    region_name: str = "Россия"
    google_country: str | None = None
    google_loc: str | None = None
    per_day: float | None = None    # content_factory.articles_per_day
    report: dict = field(default_factory=dict)   # блок report: из site.config.yml
    data_dir: Path | None = None    # engine/seo-agent/data/report
    factory_data: Path | None = None  # engine/content-factory/data
    queue_dir: Path | None = None   # engine/content-factory/queue/blog
    seo_data: Path | None = None    # engine/seo-agent/data: снимки семантики, коммерческая очередь, реестр
    env: dict = field(default_factory=dict)

    def key(self, *names: str) -> str:
        for n in names:
            v = (self.env.get(n) or os.environ.get(n) or "").strip()
            if v:
                return v
        return ""


def ctx_from_config() -> Ctx:
    """Контекст из site.config.yml и .env установки (ключи — только в памяти процесса)."""
    import config as cfg  # noqa: PLC0415
    import paths  # noqa: PLC0415
    cfg.load_env()
    root = cfg.root()
    domain = cfg.site_domain()
    try:
        base = cfg.site_base_url().rstrip("/")
    except (Exception, SystemExit):  # noqa: BLE001
        base = f"https://{domain}"
    try:
        prefix = cfg.blog_url_prefix()
    except (Exception, SystemExit):  # noqa: BLE001
        prefix = "blog"
    try:
        suffix = cfg.article_url_suffix()
    except (Exception, SystemExit):  # noqa: BLE001
        suffix = "/"
    rep = cfg.get("report") or {}
    if not isinstance(rep, dict):
        rep = {}
    lr = str(cfg.get("site.region") or "225").split(",")[0].strip() or "225"
    try:
        per_day = float(cfg.get("content_factory.articles_per_day") or 0) or None
    except (TypeError, ValueError):
        per_day = None
    counter = str(cfg.get("metrika.counter") or "").strip() or (os.environ.get("YANDEX_METRIKA_COUNTER") or "").strip()
    market = cfg.get("market") or {}
    return Ctx(root=Path(root), domain=domain, base_url=base, prefix=prefix, suffix=suffix,
               site_name=str(cfg.get("site.name") or "").strip(), counter=counter, lr=lr,
               region_name=str(rep.get("region_name") or REGION_NAMES.get(lr) or f"регион {lr}"),
               google_country=(market.get("google_country") or market.get("geo") or None),
               google_loc=(str(market["google_location"]) if market.get("google_location") else None),
               per_day=per_day, report=rep, data_dir=AGENT_DIR / "data" / "report",
               factory_data=paths.factory_data(), queue_dir=paths.content_factory() / "queue" / "blog",
               seo_data=AGENT_DIR / "data", env={})


# ───────────────────────── общее ─────────────────────────

def norm_path(url: str) -> str:
    """Адрес → путь для сравнения: без хоста, запроса, «/» и «.html» на конце, в нижнем регистре."""
    u = str(url or "")
    p = urllib.parse.urlsplit(u).path if "://" in u else u.split("?")[0].split("#")[0]
    p = urllib.parse.unquote(p).strip().lower().rstrip("/")
    return (p[:-5] if p.endswith(".html") else p) or "/"


def months(d1: dt.date, d2: dt.date) -> list:
    out, y, m = [], d1.year, d1.month
    while (y, m) <= (d2.year, d2.month):
        out.append(dt.date(y, m, 1))
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return out


def month_end(m: dt.date) -> dt.date:
    nxt = dt.date(m.year + 1, 1, 1) if m.month == 12 else dt.date(m.year, m.month + 1, 1)
    return nxt - dt.timedelta(days=1)


def _ssl():
    try:
        import certifi  # type: ignore
        return ssl.create_default_context(cafile=certifi.where())
    except Exception:  # noqa: BLE001
        return ssl.create_default_context()


def _get_json(url: str, headers: dict | None = None, timeout: int = 60, data: bytes | None = None) -> dict:
    req = urllib.request.Request(url, headers={**UA, **(headers or {})}, data=data)
    with urllib.request.urlopen(req, timeout=timeout, context=_ssl()) as r:
        return json.loads(r.read().decode("utf-8"))


def _engine(dim: dict) -> str:
    s = f"{dim.get('id') or ''} {dim.get('name') or ''}".lower()
    return "yandex" if ("yandex" in s or "яндекс" in s) else "google" if "google" in s else "other"


# ───────────────────────── статьи завода ─────────────────────────

def article_url(ctx: Ctx, slug: str) -> str:
    return ctx.base_url + "/" + (ctx.prefix + "/" if ctx.prefix else "") + slug + ctx.suffix


def factory_articles(ctx: Ctx, upto: dt.date | None = None) -> list:
    """Статьи завода по журналу публикаций: [{slug, title, date, url, path, primary_keyword, category}].
    Слаг — один раз (повторный выпуск после черновика пишет статью в журнал ещё раз)."""
    p = (ctx.factory_data or Path("/nonexistent")) / "topics_used.csv"
    if not p.exists():
        return []
    out, seen = [], set()
    with p.open(encoding="utf-8-sig", newline="") as f:
        for r in csv.DictReader(f):
            slug = (r.get("slug") or "").strip()
            st = (r.get("status") or "published").strip().lower()
            if not slug or slug in seen or st not in JOURNAL_OUT:
                continue
            d = (r.get("date") or "").strip()[:10]
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", d) or (upto and d > upto.isoformat()):
                continue
            seen.add(slug)
            url = (r.get("url") or "").strip()
            if not url.startswith("http"):
                url = article_url(ctx, slug)
            out.append({"slug": slug, "title": (r.get("title") or "").strip() or slug, "date": d, "url": url,
                        "path": norm_path(url), "primary_keyword": (r.get("primary_keyword") or "").strip(),
                        "category": (r.get("category") or "").strip()})
    out.sort(key=lambda a: (a["date"], a["slug"]))
    return out


def rubric_name(ctx: Ctx, slug: str) -> str:
    names = ctx.report.get("rubrics") or {}
    if slug in names:
        return str(names[slug])
    s = (slug or "").replace("-", " ").replace("_", " ").strip()
    return s[:1].upper() + s[1:]


def articles(ctx: Ctx, start: dt.date, upto: dt.date) -> dict:
    arts = factory_articles(ctx, upto)
    if not arts:
        return {}
    period = [a for a in arts if start.isoformat() <= a["date"] <= upto.isoformat()]
    return {"articles": {
        "count": len(period), "total": len(arts), "first": arts[0]["date"],
        "by_day": dict(sorted(Counter(a["date"] for a in period).items())),
        "rubrics": dict(Counter(rubric_name(ctx, a["category"]) for a in period if a["category"]).most_common()),
        "list": [{"date": a["date"], "title": a["title"], "url": a["url"]} for a in period][-300:],
        "source": "журнал публикаций"}}


def titles(ctx: Ctx) -> dict:
    """Адрес статьи (без «/» на конце) → заголовок — для таблиц позиций."""
    return {a["url"].rstrip("/"): a["title"] for a in factory_articles(ctx)}


# ───────────────────────── Яндекс.Метрика ─────────────────────────

def _metrika(ctx: Ctx, **q) -> dict:
    tok = ctx.key("YANDEX_METRIKA_TOKEN", "METRIKA_TOKEN")
    if not ctx.counter:
        raise NoData("нет счётчика Яндекс.Метрики (metrika.counter в site.config.yml)")
    if not tok:
        raise NoData("нет доступа к Яндекс.Метрике (YANDEX_METRIKA_TOKEN в .env)")
    params = {"ids": ctx.counter, "accuracy": "full", "limit": 100000, **q}
    url = METRIKA_API + "?" + urllib.parse.urlencode(params)
    last = None
    for attempt in range(3):
        try:
            return _get_json(url, {"Authorization": "OAuth " + tok}, timeout=90)
        except urllib.error.HTTPError as e:
            if e.code in (401, 403):
                raise NoData(f"нет доступа к счётчику Метрики {ctx.counter} — токен не от того аккаунта")
            if e.code in (429, 500, 502, 503, 504) and attempt < 2:
                time.sleep(3 * (attempt + 1))
                last = f"HTTP {e.code}"
                continue
            raise NoData(f"Яндекс.Метрика ответила ошибкой {e.code}")
        except (urllib.error.URLError, socket.timeout, ssl.SSLError, TimeoutError, OSError) as e:
            last = type(e).__name__
            time.sleep(3 * (attempt + 1))
    raise NoData(f"Яндекс.Метрика не ответила ({last})")


def _prefix_re(ctx: Ctx) -> str:
    return f"^/{ctx.prefix}/.+" if ctx.prefix else "^/.+"


def traffic_monthly(ctx: Ctx, start: dt.date, upto: dt.date) -> dict:
    """Визиты из поиска, начавшиеся со статьи завода, по календарным месяцам: Яндекс и Google отдельно
    (один счётчик на оба поисковика) + клики Google по Search Console, если она подключена."""
    arts = factory_articles(ctx, upto)
    if not arts:
        return {}
    paths = {a["path"] for a in arts}
    first = dt.date.fromisoformat(arts[0]["date"])
    r = _metrika(ctx, metrics="ym:s:visits", dimensions="ym:s:startOfMonth,ym:s:searchEngineRoot,ym:s:startURLPath",
                 filters=f"ym:s:trafficSource=='organic' AND ym:s:startURLPath=~'{_prefix_re(ctx)}'",
                 date1=first.isoformat(), date2=upto.isoformat())
    acc: dict = {}
    for row in r.get("data") or []:
        d = row["dimensions"]
        if norm_path(d[2].get("name") or "") not in paths:
            continue
        acc.setdefault((d[0].get("name") or "")[:7], Counter())[_engine(d[1])] += int(round(row["metrics"][0] or 0))
    out_m = []
    for m in months(first, upto):
        mk = m.strftime("%Y-%m")
        out_m.append({"month": mk, "label": MONTHS_NOM[m.month - 1], "yandex": acc.get(mk, {}).get("yandex", 0),
                      "google": acc.get(mk, {}).get("google", 0), "partial": month_end(m) > upto})
    gsc_clicks, gnote = None, None
    try:
        tok, prop = gsc_access(ctx)
        last = _gsc_last_day(tok, prop, upto)
        gsc_clicks = {}
        flt = f"/{ctx.prefix}/" if ctx.prefix else "/"
        for m in months(first, upto):
            d1, d2 = max(m, first), min(month_end(m), last)
            if d1 > d2:
                gsc_clicks[m.strftime("%Y-%m")] = None
                continue
            rows = _gsc_rows(tok, prop, {"startDate": d1.isoformat(), "endDate": d2.isoformat(), "dimensions": ["page"],
                                         "dimensionFilterGroups": [{"filters": [{"dimension": "page", "operator": "contains",
                                                                                  "expression": flt}]}]})
            gsc_clicks[m.strftime("%Y-%m")] = int(sum(x.get("clicks", 0) for x in rows if norm_path(x["keys"][0]) in paths))
        if last < upto:
            gnote = f"Search Console отдаёт данные с задержкой: клики Google — по {last.strftime('%d.%m')}"
    except NoData:
        gsc_clicks = None
    except Exception as e:  # noqa: BLE001 — сверка с Search Console необязательна
        gsc_clicks, gnote = None, f"Search Console не ответила ({type(e).__name__}) — клики Google не показаны"
    notes = [f"только наши статьи ({len(arts)} шт. на {upto.strftime('%d.%m')}); старые и перенесённые статьи "
             "блога не считаются", "визиты из поиска, которые начались со статьи"]
    if out_m and out_m[-1]["partial"]:
        notes.append(f"{out_m[-1]['label']} — неполный месяц (по {upto.strftime('%d.%m')})")
    if gnote:
        notes.append(gnote)
    return {"traffic_monthly": {"scope": "блог", "months": out_m, "gsc_clicks": gsc_clicks or None,
                                "source": "Яндекс.Метрика", "note": "; ".join(notes)}}


def _eng_row(visits: float, dur_sum: float, depth_sum: float, bounce_sum: float) -> dict:
    v = max(visits, 0)
    return {"visits": int(round(v)), "duration": round(dur_sum / v) if v else None,
            "depth": round(depth_sum / v, 2) if v else None, "bounce": round(bounce_sum / v, 1) if v else None}


def engagement(ctx: Ctx, start: dt.date, upto: dt.date) -> dict:
    """Время на сайте и глубина по месяцам: весь сайт, люди из поиска, читатели наших статей (визит из поиска
    начался со статьи) + сколько читателей пошли дальше блога. Месяцы «до статей» — для сравнения."""
    arts = factory_articles(ctx, upto)
    if not arts:
        return {}
    paths = {a["path"] for a in arts}
    first = dt.date.fromisoformat(arts[0]["date"])
    m0 = months(first, upto)[0]
    k = m0.year * 12 + m0.month - 1 - int(ctx.report.get("engagement_before_months") or 3)
    since = dt.date(k // 12, k % 12 + 1, 1)
    M = "ym:s:visits,ym:s:avgVisitDurationSeconds,ym:s:pageDepth,ym:s:bounceRate"
    acc: dict = {}

    def add(mk: str, key: str, row: list):
        v, d, dp, b = (float(x or 0) for x in row)
        a = acc.setdefault(mk, {}).setdefault(key, [0.0, 0.0, 0.0, 0.0])
        a[0] += v
        a[1] += v * d
        a[2] += v * dp
        a[3] += v * b

    for key, flt in (("site", None), ("organic", "ym:s:trafficSource=='organic'")):
        q = {"metrics": M, "dimensions": "ym:s:startOfMonth", "date1": since.isoformat(), "date2": upto.isoformat()}
        if flt:
            q["filters"] = flt
        for row in _metrika(ctx, **q).get("data") or []:
            add((row["dimensions"][0].get("name") or "")[:7], key, row["metrics"])
    r = _metrika(ctx, metrics=M, dimensions="ym:s:startOfMonth,ym:s:startURLPath",
                 filters=f"ym:s:trafficSource=='organic' AND ym:s:startURLPath=~'{_prefix_re(ctx)}'",
                 date1=first.isoformat(), date2=upto.isoformat())
    for row in r.get("data") or []:
        if norm_path(row["dimensions"][1].get("name") or "") in paths:
            add((row["dimensions"][0].get("name") or "")[:7], "articles", row["metrics"])
    out_m = []
    for m in months(since, upto):
        mk = m.strftime("%Y-%m")
        got = acc.get(mk) or {}
        item = {"month": mk, "label": MONTHS_NOM[m.month - 1], "partial": month_end(m) > upto, "before": m < m0}
        for key in ("site", "organic", "articles"):
            if key in got:
                item[key] = _eng_row(*got[key])
        out_m.append(item)
    beyond = None
    slugs = [a["slug"] for a in arts if re.fullmatch(r"[a-z0-9-]+", a["slug"])]
    if slugs and ctx.prefix and len(slugs) <= 400:
        rx = f"^/{ctx.prefix}/(" + "|".join(slugs) + ")"
        base = f"ym:s:trafficSource=='organic' AND ym:s:startURLPath=~'{rx}'"
        try:
            tot = _metrika(ctx, metrics="ym:s:visits", filters=base, date1=start.isoformat(), date2=upto.isoformat())
            out = _metrika(ctx, metrics="ym:s:visits", filters=f"{base} AND EXISTS(ym:pv:URLPath!~'^/{ctx.prefix}/')",
                           date1=start.isoformat(), date2=upto.isoformat())
            tv, ov = int(round((tot.get("totals") or [0])[0] or 0)), int(round((out.get("totals") or [0])[0] or 0))
            beyond = {"visits": tv, "went_on": ov, "share": round(ov / tv * 100, 1) if tv else None}
        except NoData:
            beyond = None
    notes = ["время на сайте — средняя длительность визита по Яндекс.Метрике; глубина — сколько страниц открыл "
             "человек за визит", "«читатели статей» — визиты из поиска, которые начались с нашей статьи; старые "
             "статьи блога не считаются"]
    if out_m and out_m[-1]["partial"]:
        notes.append(f"{out_m[-1]['label']} — неполный месяц (по {upto.strftime('%d.%m')})")
    return {"engagement": {"months": out_m, "beyond": beyond, "first_article": first.isoformat(),
                           "niche": ctx.report.get("niche") or "", "source": "Яндекс.Метрика", "note": "; ".join(notes)}}


# ── цели Метрики: заявки и шаги к покупке ──

LEAD_WORDS = re.compile(r"заявк|форм|звон|телефон|phone|call|whatsapp|ватсап|telegram|телеграм|почт|mail|"
                        r"заказ|покупк|purchase|order|оплат|запис|lead|отправ|submit|обратн|консульт", re.I)
MICRO_WORDS = re.compile(r"корзин|cart|basket|карточк|товар|product|оформлен|checkout|открыл|открыт|"
                         r"просмотр|клик по кнопке|view", re.I)
SKIP_GOAL = re.compile(r"автоцел|автоматическ|посещен|просмотр\s+\d|скролл|scroll|прокрут|время на сайте|"
                       r"ecommerce|поиск по сайту|скачиван|файл|отзыв|review|подписк|subscribe", re.I)


def metrika_goals(ctx: Ctx) -> list:
    """Цели счётчика: [{id, name, type}] — management API Метрики."""
    tok = ctx.key("YANDEX_METRIKA_TOKEN", "METRIKA_TOKEN")
    if not (ctx.counter and tok):
        raise NoData("нет счётчика или токена Яндекс.Метрики (metrika.counter, YANDEX_METRIKA_TOKEN)")
    try:
        d = _get_json(METRIKA_MGMT.format(id=ctx.counter), {"Authorization": "OAuth " + tok}, timeout=40)
    except urllib.error.HTTPError as e:
        raise NoData(f"Метрика не отдала цели (HTTP {e.code})")
    except Exception as e:  # noqa: BLE001
        raise NoData(f"Метрика не ответила ({type(e).__name__})")
    return [{"id": str(g.get("id")), "name": (g.get("name") or "").strip(), "type": g.get("type") or ""}
            for g in d.get("goals") or [] if g.get("id")]


def suggest_goals(goals: list) -> tuple[dict, dict]:
    """Цели счётчика → (заявки, шаги к покупке) по названиям. Подсказка, а не истина: человек сверяет."""
    leads, micro = {}, {}
    for g in goals:
        name = g["name"]
        if not name or SKIP_GOAL.search(name):
            continue
        if MICRO_WORDS.search(name) and not re.search(r"оформлен\w* заказ|покупк|оплат", name, re.I):
            micro[g["id"]] = name
        elif LEAD_WORDS.search(name):
            leads[g["id"]] = name
    return leads, micro


def _goal_map(raw) -> dict:
    if isinstance(raw, dict):
        return {str(k): str(v) for k, v in raw.items() if str(k).strip()}
    if isinstance(raw, list):
        return {str(x): f"цель {x}" for x in raw if str(x).strip()}
    return {}


def leads_articles(ctx: Ctx, start: dt.date, upto: dt.date) -> dict:
    """Заявки и шаги к покупке в визитах, которые НАЧАЛИСЬ с нашей статьи (любой источник; цель — на любой
    странице сайта) — главная цифра. Отдельно — визиты, где статью открыли по ходу (вошли с другой страницы)."""
    goals = _goal_map(ctx.report.get("lead_goals"))
    micro = _goal_map(ctx.report.get("micro_goals"))
    auto = False
    if not goals:
        try:
            goals, sug_micro = suggest_goals(metrika_goals(ctx))
        except NoData:
            raise
        micro = micro or sug_micro
        auto = True
        if not goals:
            raise NoData("в Яндекс.Метрике не нашли целей-заявок (настройте report.lead_goals — "
                         "список целей счётчика: report goals)")
    arts = factory_articles(ctx, upto)
    if not arts:
        return {}
    by_path = {a["path"]: a for a in arts}
    d1, d2 = start.isoformat(), upto.isoformat()
    all_goals = {**goals, **{k: v for k, v in micro.items() if k not in goals}}
    ids = list(all_goals)
    entry = {g: Counter() for g in ids}
    entry_visits = 0
    for i in range(0, len(ids), 19):          # в одном запросе Метрики — до 20 метрик
        part = ids[i:i + 19]
        r = _metrika(ctx, metrics="ym:s:visits," + ",".join(f"ym:s:goal{g}visits" for g in part),
                     dimensions="ym:s:startURLPath", filters=f"ym:s:startURLPath=~'{_prefix_re(ctx)}'", date1=d1, date2=d2)
        for row in r.get("data") or []:
            pth = norm_path(row["dimensions"][0].get("name") or "")
            if pth not in by_path:
                continue
            if i == 0:
                entry_visits += int(round(row["metrics"][0] or 0))
            for g, v in zip(part, row["metrics"][1:]):
                if v:
                    entry[g][pth] += int(round(v))
    side = {g: Counter() for g in goals}
    slugs = [a["slug"] for a in arts if re.fullmatch(r"[a-z0-9-]+", a["slug"])]
    if ctx.prefix and slugs:
        def touched(goal: str, group: list) -> int:
            rx = f"^/{ctx.prefix}/(" + "|".join(group) + ")"
            rr = _metrika(ctx, metrics=f"ym:s:goal{goal}visits",
                          filters=f"EXISTS(ym:pv:URLPath=~'{rx}') AND ym:s:startURLPath!~'{rx}'", date1=d1, date2=d2)
            return int(round((rr.get("totals") or [0])[0] or 0))

        def bisect(goal: str, group: list, k: int) -> None:   # делим пополам, пока в группе есть цели
            if k <= 0:
                return
            if len(group) == 1:
                side[goal][norm_path(f"/{ctx.prefix}/{group[0]}")] = k
                return
            half = len(group) // 2
            bisect(goal, group[:half], touched(goal, group[:half]))
            bisect(goal, group[half:], touched(goal, group[half:]))

        for g in goals:
            for j in range(0, len(slugs), 60):         # длинная регулярка не влезает в адрес запроса
                chunk = slugs[j:j + 60]
                bisect(g, chunk, touched(g, chunk))
    rows, per_goal = [], []
    for g, label in all_goals.items():
        is_lead = g in goals
        e_n = sum(entry[g].values())
        s_n = sum(side[g].values()) if g in side else None
        per_goal.append({"goal": g, "label": label, "kind": "lead" if is_lead else "micro", "entry": e_n, "side": s_n})
        for pth, v in entry[g].items():
            rows.append({"title": by_path[pth]["title"], "url": by_path[pth]["url"], "count": v,
                         "kind": label + " · вход со статьи", "group": "lead" if is_lead else "micro"})
        for pth, v in (side.get(g) or {}).items():
            if pth in by_path:
                rows.append({"title": by_path[pth]["title"], "url": by_path[pth]["url"], "count": v,
                             "kind": label + " · статья по ходу визита", "group": "lead"})
    rows.sort(key=lambda x: (x["group"] != "lead", -x["count"]))
    out = {"count": sum(x["entry"] for x in per_goal if x["kind"] == "lead"),
           "side": sum(x["side"] or 0 for x in per_goal if x["kind"] == "lead"),
           "entry_visits": entry_visits, "by_goal": per_goal, "by_article": rows, "source": "Яндекс.Метрика"}
    if auto:
        out["auto_goals"] = True
    return {"leads_articles": out}


# ───────────────────────── Search Console (без библиотек Google) ─────────────────────────

_GSC: dict = {}


def _gindex():
    import importlib.util  # noqa: PLC0415
    p = AGENT_DIR.parent / "komcentr" / "gindex.py"
    if not p.exists():
        raise NoData("в этой сборке нет проверки индекса Google (engine/komcentr/gindex.py)")
    spec = importlib.util.spec_from_file_location("sf_report_gindex", p)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def gsc_access(ctx: Ctx) -> tuple[str, str]:
    """(access-токен, ресурс) Search Console — тем же входом, что у командного центра."""
    if "v" in _GSC:
        if isinstance(_GSC["v"], Exception):
            raise _GSC["v"]
        return _GSC["v"]
    gi = _gindex()
    try:
        tok = gi.token(lambda n: ctx.key(n), str(AGENT_DIR))
        prop = gi.site_property(tok, ctx.domain, ctx.key("GSC_SITE_URL") or None)
        if not prop:
            raise NoData("сайта нет в этом аккаунте Search Console (или GSC_SITE_URL указан неверно)")
        _GSC["v"] = (tok, prop)
        return _GSC["v"]
    except gi.NoAccess as e:
        _GSC["v"] = NoData(str(e))
        raise _GSC["v"]
    except NoData as e:
        _GSC["v"] = e
        raise


def _gsc_post(tok: str, prop: str, body: dict) -> dict:
    url = "https://www.googleapis.com/webmasters/v3/sites/" + urllib.parse.quote(prop, safe="") + "/searchAnalytics/query"
    return _get_json(url, {"Authorization": "Bearer " + tok, "Content-Type": "application/json"}, timeout=90,
                     data=json.dumps(body).encode("utf-8"))


def _gsc_rows(tok: str, prop: str, body: dict) -> list:
    out, start = [], 0
    while True:
        rows = _gsc_post(tok, prop, {**body, "rowLimit": 25000, "startRow": start}).get("rows", [])
        out += rows
        if len(rows) < 25000:
            return out
        start += 25000


def _gsc_last_day(tok: str, prop: str, upto: dt.date) -> dt.date:
    rows = _gsc_post(tok, prop, {"startDate": (upto - dt.timedelta(days=10)).isoformat(), "endDate": upto.isoformat(),
                                 "dimensions": ["date"], "rowLimit": 20}).get("rows", [])
    days = sorted(r["keys"][0] for r in rows)
    return dt.date.fromisoformat(days[-1]) if days else upto - dt.timedelta(days=3)


# ───────────────────────── индекс (как в командном центре) ─────────────────────────

GSTATE = {"PASS": "в индексе"}


def _komcentr():
    import importlib.util  # noqa: PLC0415
    p = AGENT_DIR.parent / "komcentr" / "build.py"
    if not p.exists():
        raise NoData("в этой сборке нет командного центра (engine/komcentr) — индекс не посчитать")
    sys.path.insert(0, str(p.parent))
    spec = importlib.util.spec_from_file_location("sf_report_komcentr", p)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _ya_words(note: str) -> str:
    n = (note or "").lower()
    if "нет токена" in n:
        return "нет доступа к Яндекс.Вебмастеру (YANDEX_WEBMASTER_TOKEN в .env) — посчитаем, как только он появится"
    if "не подтвержд" in n or "нет в этом аккаунте" in n:
        return "сайта нет в этом аккаунте Яндекс.Вебмастера — посчитаем, как только появится доступ"
    if "не отдал" in n or "не ответил" in n or "сбор без сети" in n:
        return WEBMASTER_DOWN
    return f"Яндекс.Вебмастер: {note}" if note else WEBMASTER_DOWN


def index(ctx: Ctx, start: dt.date, upto: dt.date) -> dict:
    """Сколько наших статей в поиске Яндекса (Вебмастер) и в индексе Google (проверка каждого адреса).
    Тот же счёт и тот же кэш, что у кольца индекса в командном центре: цифры совпадают."""
    arts = factory_articles(ctx, upto)
    if not arts:
        return {}
    kc = _komcentr()
    cfg = kc.autofill({"factory": str(ctx.root)}, 1)
    cfg["_env"] = {**cfg.get("_env", {}), **ctx.env}
    urls = {a["url"]: a["date"] for a in arts}
    days = kc.day_list(kc.today(), kc.DAYS)
    state = kc._load_state()  # noqa: SLF001
    ix = kc.build_index_articles(cfg, urls, days, True, state)
    try:
        import importlib  # noqa: PLC0415
        gi = sys.modules.get("gindex") or importlib.import_module("gindex")
        gi.G_BUDGET_S = max(gi.G_BUDGET_S, int(ctx.report.get("index_budget_s") or 600))
    except Exception:  # noqa: BLE001
        pass
    ring = kc.build_ring(cfg, urls, ix, days, state)
    try:
        state["updated"] = kc.now_iso()
        kc._save_state(state)  # noqa: SLF001
    except OSError:
        pass
    pub = len(arts)
    ya = {"in": ring.get("ya"), "error": None if ring.get("ya") is not None else _ya_words(ring.get("ya_note") or ix.get("note"))}
    if ya["in"] is None and ix.get("source") != "none" and ix.get("now") is not None:
        ya = {"in": ix["now"], "error": None}
    go = {"in": ring.get("go"), "checked": ring.get("go_checked"), "error": ring.get("go_note") if ring.get("go") is None else None,
          "note": ring.get("go_note") if ring.get("go") is not None else None}
    if ya["in"] is None and go["in"] is None:
        raise NoData(f"индекс не посчитан: {ya['error']}; Google — {go['error'] or 'нет данных'}")
    return {"index": {"published": pub, "yandex": ya, "google": go, "checked": dt.date.today().isoformat(),
                      "source": "Яндекс.Вебмастер, Google Search Console"}}


# ───────────────────────── позиции и нейроответы (XMLRiver) ─────────────────────────

def _geo_watch():
    from modules import geo_watch  # noqa: PLC0415
    return geo_watch


def serp_creds(ctx: Ctx) -> tuple[str, str] | None:
    user, key = ctx.key("XMLRIVER_USER"), ctx.key("XMLRIVER_KEY")
    return (user, key) if user and key else None


def _google_geo(ctx: Ctx) -> dict:
    if ctx.google_loc:
        return {"loc": ctx.google_loc}
    code = str(ctx.google_country or "ru").strip().lower()
    if code.isdigit():
        return {"country": code}
    try:
        countries = json.loads((AGENT_DIR / "modules" / "xmlriver_countries.json").read_text(encoding="utf-8"))["countries"]
        if code in countries:
            return {"country": str(countries[code])}
    except (OSError, ValueError, KeyError):
        pass
    return {"country": "2643"}


def serp_queries(ctx: Ctx, upto: dt.date, limit: int = 0) -> list:
    """(главный запрос, адрес статьи) по всем статьям периода и раньше; limit > 0 — свежие N."""
    seen, out = set(), []
    for a in factory_articles(ctx, upto):
        q = a["primary_keyword"]
        if q and q.lower() not in seen:
            seen.add(q.lower())
            out.append((q, a["url"]))
    return out[-limit:] if limit else out


def serp(ctx: Ctx, start: dt.date, upto: dt.date, *, limit: int = 0, progress=None, get=None,
         workers: int | None = None) -> dict:
    """Место ИМЕННО нашей статьи по её главному запросу в живой выдаче Яндекса (регион сайта) и Google +
    ссылается ли на неё нейроответ (Алиса, режим ИИ Google). Кэш на день — повторный прогон не платит."""
    qs = serp_queries(ctx, upto, limit)
    if not qs:
        return {}
    creds = serp_creds(ctx)
    if not creds:
        raise NoData("места статей в выдаче не проверяли: нет ключа сервиса выдачи XMLRiver (XMLRIVER_USER и XMLRIVER_KEY в .env)")
    user, key = creds
    gw = _geo_watch()
    fetch = get or gw._get  # noqa: SLF001 — штатный GET XMLRiver с повторами «Выполните перезапрос»
    domain = ctx.domain.removeprefix("www.")
    today = dt.date.today().isoformat()
    cache_p = (ctx.data_dir or AGENT_DIR / "data" / "report") / f"serp-{today}.json"
    try:
        cache = json.loads(cache_p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        cache = {}
    for old in (ctx.data_dir or Path("/nonexistent")).glob("serp-*.json"):
        if old.name != cache_p.name:
            try:
                old.unlink()
            except OSError:
                pass

    lock = threading.Lock()

    def measure(xml: str, url: str) -> dict:
        res = gw._parse_serp(xml, domain)  # noqa: SLF001
        path = norm_path(url)
        found = re.findall(r"<url>(.*?)</url>", xml)[:10]
        pos = next((i for i, u in enumerate(found, 1)
                    if gw._is_ours(urllib.parse.urlparse(u).netloc.lower().removeprefix("www."), domain)  # noqa: SLF001
                    and norm_path(u) == path), None)
        out = {"pos": pos, "ai": res.get("ai"), "cited_site": bool(res.get("cited")), "cited": None, "ai_text": None}
        inner = re.search(r"<ai>(.*?)</ai>", xml, re.S)
        if inner:
            doc = urllib.parse.unquote(gw._decode_ai_payload(inner.group(1)) or "")  # noqa: SLF001
            out["cited"] = (urllib.parse.urlparse(url).path.rstrip("/") in doc) if doc else None
            txt = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", doc)
            txt = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", txt)).replace("&nbsp;", " ").strip()
            out["ai_text"] = txt[:900] or None
        return out

    def one(query: str, url: str, engine: str) -> dict:
        ck = f"{engine}|{query}|{url}"
        with lock:
            hit = cache.get(ck)
        if hit and not hit.get("error"):
            return hit
        params = {"user": user, "key": key, "query": query, "groupby": 10, "ai": 1}
        if engine == "yandex":
            params["lr"] = ctx.lr
        else:
            params.update(_google_geo(ctx))
        xml = fetch(gw.ENGINES[engine] + "?" + urllib.parse.urlencode(params))
        m = re.search(r"<error[^>]*>(.*?)</error>", xml or "", re.S)
        err = m.group(1).strip() if m else ("" if xml else "поисковик не ответил после повторов")
        res = {"pos": None, "ai": None, "cited": None, "error": err[:120]} if err else measure(xml, url)
        with lock:
            cache[ck] = res
        return res

    jobs = [(q, u, e) for q, u in qs for e in ("yandex", "google")]
    results: dict = {}
    n_workers = max(1, int(workers or ctx.report.get("serp_workers") or 4))
    done = 0
    t0 = time.monotonic()

    def save_cache():
        with lock:
            blob = json.dumps(cache, ensure_ascii=False)
        try:
            cache_p.parent.mkdir(parents=True, exist_ok=True)
            cache_p.write_text(blob, encoding="utf-8")
        except OSError:
            pass

    for attempt in range(2):                     # второй проход — по тому, что поисковик не отдал
        todo = [j for j in jobs if j not in results or results[j].get("error")]
        if not todo:
            break
        with cf.ThreadPoolExecutor(max_workers=n_workers) as ex:
            futs = {ex.submit(one, *j): j for j in todo}
            for f in cf.as_completed(futs):
                j = futs[f]
                try:
                    results[j] = f.result()
                except Exception as e:  # noqa: BLE001
                    results[j] = {"pos": None, "ai": None, "cited": None, "error": type(e).__name__}
                if attempt == 0:
                    done += 1
                    if progress and (done % 10 == 0 or done == len(jobs)):
                        save_cache()
                        progress(done, len(jobs), time.monotonic() - t0)
        save_cache()
    checked = today
    pos_rows, geo_rows = [], []
    for q, u in qs:
        y, g = results.get((q, u, "yandex")) or {}, results.get((q, u, "google")) or {}
        pos_rows.append({"query": q, "url": u, "pos": y.get("pos"), "google": g.get("pos"),
                         "unmeasured": [e for e, r in (("yandex", y), ("google", g)) if r.get("error") or not r]})
        for eng, r, label in (("yandex", y, "Алиса / Нейро"), ("google", g, "Google · режим ИИ")):
            if r.get("ai"):
                geo_rows.append({"query": q, "url": u, "engine": label, "cited": bool(r.get("cited")),
                                 "cited_site": bool(r.get("cited_site")), "ai_text": r.get("ai_text")})
    return {"positions": {"rows": pos_rows, "region": ctx.region_name, "checked": checked, "depth": 10,
                          "source": "выдача Яндекса и Google"},
            "geo": {"rows": geo_rows, "asked": len(qs), "checked": checked, "source": "ИИ-ответы Яндекса и Google"}}


# ───────────────────────── семантика ─────────────────────────

def _num(x) -> float:
    try:
        return float(x or 0)
    except (TypeError, ValueError):
        return 0.0


def _read_csv(p: Path) -> list:
    try:
        with p.open(encoding="utf-8-sig", newline="") as f:
            return list(csv.DictReader(f))
    except OSError:
        return []


def _freq_table(ctx: Ctx) -> dict:
    """Частотность, которую завод уже снял (Вордстат, регион сайта): снимки семантики, сид, план тем."""
    F: dict = {}
    sem = (ctx.seo_data or AGENT_DIR / "data") / "semantic"
    snaps = sorted(p for p in sem.glob("20*.json") if re.fullmatch(r"20\d\d-\d\d-\d\d\.json", p.name)) if sem.is_dir() else []
    for p in reversed(snaps[-3:]):
        try:
            for q in json.loads(p.read_text(encoding="utf-8")).get("queries") or []:
                if q.get("source") == "wordstat" and q.get("text"):
                    F.setdefault(q["text"].lower().strip(), int(q.get("impressions") or 0))
        except (OSError, ValueError, AttributeError):
            continue
    for r in _read_csv((ctx.seo_data or AGENT_DIR / "data") / "wordstat_seed.csv"):
        if r.get("query"):
            F.setdefault(r["query"].lower().strip(), int(_num(r.get("frequency"))))
    for fp in ctx.report.get("freq_files") or []:
        p = Path(os.path.expanduser(str(fp)))
        if not p.is_absolute():
            p = ctx.root / p
        try:
            raw = p.read_text(encoding="utf-8")
            rows = json.loads(raw) if p.suffix == ".json" else list(csv.DictReader(io.StringIO(raw)))
        except (OSError, ValueError):
            continue
        for r in rows if isinstance(rows, list) else []:
            if isinstance(r, dict):
                k, v = (r.get("primary_keyword") or r.get("query") or "").lower().strip(), \
                    _num(r.get("wordstat_frequency") or r.get("frequency") or r.get("freq"))
                if k and v:
                    F.setdefault(k, int(v))
    return F


def _wordstat_live(ctx: Ctx, phrases: list, budget: int = 60) -> dict:
    """Частотность недостающих фраз в Вордстате (Яндекс Облако), кэш на 30 дней. Квота ~100 вызовов/час."""
    cf_ = (ctx.data_dir or AGENT_DIR / "data" / "report") / "wordstat-cache.json"
    try:
        cache = json.loads(cf_.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        cache = {}
    fresh = (dt.date.today() - dt.timedelta(days=30)).isoformat()
    key, folder = ctx.key("YANDEX_CLOUD_API_KEY"), ctx.key("YC_FOLDER_ID")
    out, calls = {}, 0
    for ph in phrases:
        k = ph.lower().strip()
        hit = cache.get(k)
        if hit and hit.get("at", "") >= fresh:
            out[k] = hit["n"]
            continue
        if not (key and folder) or calls >= budget:
            continue
        body = json.dumps({"phrase": re.sub(r"[^\w\s-]", " ", ph), "numPhrases": 1, "regions": [str(ctx.lr)],
                           "folderId": folder}, ensure_ascii=False).encode("utf-8")
        calls += 1
        try:
            d = _get_json("https://searchapi.api.cloud.yandex.net/v2/wordstat/topRequests",
                          {"Authorization": f"Api-Key {key}", "Content-Type": "application/json"}, timeout=40, data=body)
            n = int(d.get("totalCount") or 0)
            cache[k] = {"n": n, "at": dt.date.today().isoformat()}
            out[k] = n
            time.sleep(0.3)
        except Exception:  # noqa: BLE001
            continue
    try:
        cf_.parent.mkdir(parents=True, exist_ok=True)
        cf_.write_text(json.dumps(cache, ensure_ascii=False, indent=1), encoding="utf-8")
    except OSError:
        pass
    return out


LEAD_KW = ("стоимост", "сколько стоит", "цена", "прайс", "тариф", "заказать", "купить", "сколько зараб",
           "что выбрать", " или ", "сравнен", "отзыв", "рейтинг", "лучш", "под ключ", "срок", "как выбрать")


def _queue_items(ctx: Ctx) -> list:
    """Готовые статьи в очереди выпуска — тем же правилом, что «готово к выпуску» в командном центре
    (без черновиков, задержанных, квитанций доставки): тема, главный запрос, рубрика."""
    qd = ctx.queue_dir
    if not qd or not qd.is_dir():
        return []
    try:
        man = json.loads((qd.parent / "manifest.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        man = {}
    man = man if isinstance(man, dict) else {}
    try:
        kc = _komcentr()
        ready = kc._ready_queue_files({"globs": [str(qd / "*")], "exts": [".md", ".mdx", ".json", ".html"]})  # noqa: SLF001
    except Exception:  # noqa: BLE001 — нет командного центра: простое правило
        ready = [(str(f), {}) for f in sorted(qd.iterdir())
                 if f.suffix.lower() in (".md", ".mdx") and f.is_file()]
    out = []
    for path, fm in ready:
        name = Path(path).name
        slug = name.split(".")[0]
        meta = man.get(slug) if isinstance(man.get(slug), dict) else {}
        fm = fm if isinstance(fm, dict) else {}
        out.append({"slug": slug, "topic": str(meta.get("topic") or fm.get("title") or slug),
                    "primary_keyword": str(meta.get("primary_keyword") or fm.get("primary_keyword") or ""),
                    "category": str(meta.get("category") or fm.get("category") or "")})
    return out


def semantics(ctx: Ctx, start: dt.date, upto: dt.date) -> dict:
    """Что из собранных тем уже закрыто статьями (частотность), что осталось, и темы следующего месяца —
    в том порядке, в каком завод их берёт: готовые к выпуску, затем план тем."""
    arts = factory_articles(ctx, upto)
    backlog = _read_csv((ctx.factory_data or Path("/nonexistent")) / "topics_backlog.csv")
    if not arts and not backlog:
        return {}
    used_keys = {a["primary_keyword"].lower() for a in arts if a["primary_keyword"]} | {a["slug"].lower() for a in arts}
    try:
        cq = [x for x in json.loads(((ctx.seo_data or AGENT_DIR / "data") / "commercial" / "queue.json").read_text(encoding="utf-8")).get("items") or []
              if (x.get("status") or "open") == "open"]
    except (OSError, ValueError, AttributeError):
        cq = []
    cq_keys = {(x.get("query") or "").strip().lower() for x in cq}
    signals = LEAD_KW + tuple(str(x).strip().lower() for x in (ctx.report.get("lead_signals") or []) if str(x).strip())

    def lead_score(r: dict) -> int:
        sc = {"transactional": 2, "commercial": 2}.get((r.get("intent") or "").lower(), 0)
        kw = f"{r.get('primary_keyword')} {r.get('secondary_keywords')}".lower()
        return sc + (1 if any(x in kw for x in signals) else 0)

    plan, service_from_backlog = [], []
    for r in backlog:
        k = (r.get("primary_keyword") or "").strip()
        if not k or k.lower() in used_keys:
            continue
        if k.lower() in cq_keys:
            service_from_backlog.append(k)
            continue
        if (r.get("provisional") or "").strip().lower() in ("1", "true", "yes"):
            continue
        plan.append(r)
    fifo = False
    try:
        sys.path.insert(0, str(AGENT_DIR.parent / "content-factory"))
        import config as cfg  # noqa: PLC0415
        from queue_policy import order_mode  # noqa: PLC0415
        fifo = order_mode(cfg.get("content_factory") or {}) == "fifo"
    except Exception:  # noqa: BLE001 — порядок по умолчанию: денежность, приоритет, частотность
        fifo = False
    if not fifo:
        plan.sort(key=lambda r: (-lead_score(r), -_num(r.get("priority")), -_num(r.get("wordstat_frequency"))))
    queue = [q for q in _queue_items(ctx) if (q["primary_keyword"] or q["slug"]).lower() not in used_keys]
    qkeys = {q["primary_keyword"].lower() for q in queue if q["primary_keyword"]}
    plan = [r for r in plan if r["primary_keyword"].strip().lower() not in qkeys]

    F = _freq_table(ctx)
    for r in backlog:
        k, v = (r.get("primary_keyword") or "").lower().strip(), _num(r.get("wordstat_frequency"))
        if k and v and k not in F:
            F[k] = int(v)
    want = [a["primary_keyword"] for a in arts if a["primary_keyword"]] + [q["primary_keyword"] for q in queue] + \
           [x.get("query") or "" for x in cq]
    missing = [k for k in dict.fromkeys(w.strip() for w in want if w.strip()) if k.lower() not in F]
    if missing:
        F.update(_wordstat_live(ctx, missing, int(ctx.report.get("wordstat_budget") or 60)))

    def fq(k: str):
        return F.get((k or "").lower().strip())

    cov_keys = list(dict.fromkeys(a["primary_keyword"].lower() for a in arts if a["primary_keyword"]))
    cov_f = [fq(k) for k in cov_keys]
    covered_by = {}
    try:
        reg = json.loads(((ctx.seo_data or AGENT_DIR / "data") / "semantics" / "cluster-registry.json").read_text(encoding="utf-8"))
        for cl in (reg.get("clusters") or {}).values():
            if cl.get("status") == "covered" and cl.get("covered_by"):
                for q in cl.get("queries") or []:
                    covered_by.setdefault(str(q).lower().strip(), cl["covered_by"])
    except (OSError, ValueError, AttributeError):
        pass
    stop = {"что", "такое", "как", "для", "в", "на", "и", "это", "ли", "по", "с", "о"}

    def core(k: str) -> frozenset:
        return frozenset(w[:5] for w in re.findall(r"[a-zа-яё0-9]+", k.lower()) if w not in stop)

    rules = [(str(x[0]), str(x[1])) for x in ctx.report.get("offtopic") or [] if isinstance(x, (list, tuple)) and len(x) >= 2]
    seen_core: dict = {}
    nxt = []
    for q in queue:
        nxt.append({"query": q["primary_keyword"] or q["topic"], "topic": q["topic"], "freq": fq(q["primary_keyword"]),
                    "section": rubric_name(ctx, q["category"]) if q["category"] else "", "ready": True})
        seen_core.setdefault(core(q["primary_keyword"] or q["topic"]), q["primary_keyword"] or q["topic"])
    for r in plan:
        k = r["primary_keyword"].strip()
        item = {"query": k, "freq": fq(k), "section": rubric_name(ctx, (r.get("category") or "").strip()) if r.get("category") else "",
                "topic": (r.get("topic") or "").strip()}
        if k.lower() in covered_by:
            item["duplicate_of"] = covered_by[k.lower()]
        ck = core(k)
        if ck and ck in seen_core:
            item["duplicate_of"] = item.get("duplicate_of") or f"тема «{seen_core[ck]}» выше в плане"
        seen_core.setdefault(ck, k)
        for rx, why in rules:
            try:
                if re.search(rx, f"{k} {item['topic']}".lower()):
                    item["offtopic"], item["offtopic_reason"] = True, why
                    break
            except re.error:
                continue
        nxt.append(item)
    offer = ctx.report.get("offer") or {}
    need = int(offer.get("per_month") or round((ctx.per_day or 4) * 30))
    clean = [x for x in nxt if not x.get("offtopic") and not x.get("duplicate_of")]
    serv = [{"query": x.get("query"), "freq": fq(x.get("query") or "")} for x in cq]
    notes = [f"частотность — Вордстат, {ctx.region_name}, широкое соответствие главного запроса: это верхняя оценка спроса"]
    if len(clean) < need:
        notes.append(f"в плане {len(clean)} тем, на месяц при текущем темпе нужно ≈{need}; остальные темы добираются "
                     "еженедельным сбором семантики")
    unknown = sum(1 for v in cov_f if v is None)
    if unknown:
        notes.append(f"у {unknown} из {len(cov_keys)} опубликованных тем частотность не снята — в сумму не вошли")
    return {"semantics": {
        "covered": {"topics": len(cov_keys), "freq": int(sum(v for v in cov_f if v)), "freq_unknown": unknown},
        "remaining": {"topics": len(clean), "freq": int(sum(x["freq"] or 0 for x in clean)),
                      "freq_unknown": sum(1 for x in clean if x["freq"] is None)},
        "service": {"topics": len(serv), "freq": int(sum(x["freq"] or 0 for x in serv))} if serv else None,
        "next_month": [x for x in nxt if not x.get("offtopic") and not x.get("duplicate_of")][:max(need, 1)],
        "per_month": need,
        "freq_label": f"частотность главного запроса в месяц, Вордстат, {ctx.region_name}",
        "source": "план тем и семантическое ядро", "note": "; ".join(notes)}}


# (имя, сборщик) — порядок сбора. serp — отдельно: долгий и платный, у него свой флаг --no-serp.
COLLECTORS = [("articles", articles), ("traffic_monthly", traffic_monthly), ("engagement", engagement),
              ("index", index), ("leads_articles", leads_articles), ("semantics", semantics)]
