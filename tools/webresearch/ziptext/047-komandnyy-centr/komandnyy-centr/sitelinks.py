#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Ссылки сайта из карты сайта — для командного центра и команды `ssylki` (1.46).

Зачем. Участник Цеха (24.11.2026): «вывести список ссылок из sitemap, чтобы было удобно
скопировать — отправить боту-индексатору или на принудительный переобход; в командном центре
просто консоль со всеми ссылками, по коммерческим страницам и статьям». Без моделей и без
лишних запросов: карта читается кодом раз в сутки, между сборками — из кэша.

Что делает:
  * читает карту сайта: robots.txt (строки `Sitemap:`) + /sitemap.xml + `stack.sitemap_url`,
    вложенные карты индекса (sitemapindex) и .xml.gz; не ответили — /sitemap_index.xml;
  * берёт только адреса своего сайта (с www и без), без повторов, с потолком адресов,
    вложенных карт и времени;
  * делит адреса на «Коммерческие», «Статьи» и «Прочее» (политика, теги, страницы листинга):
    сначала по знаниям самого завода (журнал выпуска topics_used.csv, реестр ключей
    seo/keymap.json, слаги файлов статей, префикс блога из site.config.yml), потом по
    шаблонам адреса — тем же наборам слов, что у коммерческого слоя завода
    (`modules/commercial_inventory.py`: _INFO_PARTS, _SERVICE_PARTS, _SERVICE_WORDS);
  * «новые за N дней» — по дате выхода в журнале завода, по дню, когда адрес впервые появился
    в карте (кэш помнит прошлые списки), и по <lastmod>, если карта не ставит всем страницам
    сегодняшнюю дату.

Только стандартная библиотека: модуль копируется как есть в стартер-пак командного центра Цеха
(урок 3.1), где установки завода может и не быть рядом.

Кэш — engine/komcentr/data/site-links.json (папку data/ обновление завода не трогает).
"""
from __future__ import annotations

import datetime as dt
import gzip
import html
import json
import os
import re
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

UA = "Mozilla/5.0 (compatible; seo-factory-sitelinks/1.46)"
TIMEOUT = 15            # секунд на один запрос
DEADLINE = 60           # секунд на всё чтение карты
MAX_URLS = 5000         # больше в консоль не берём: это уже каталог товаров, а не список для бота
MAX_FILES = 30          # вложенных карт индекса
MAX_BYTES = 25 * 1024 * 1024   # одна карта (после распаковки)
TTL_H = 24              # свежий список — раз в сутки
RETRY_H = 6             # карта не ответила — следующая попытка не раньше
NEW_DAYS = 7
SCHEMA = "site-links/1"

GROUPS = (("commercial", "Коммерческие"), ("articles", "Статьи"), ("other", "Прочее"))

# Те же наборы, что у коммерческого слоя завода (engine/seo-agent/modules/commercial_inventory.py):
# там они решают, что идёт в реестр как «продающая» страница, здесь — в какую группу ссылка.
INFO_PARTS = {
    "blog", "news", "novosti", "article", "articles", "stati", "statya", "post",
    "posts", "publikacii", "wiki", "spravochnik", "slovar", "faq", "vopros",
    "voprosy", "baza-znaniy", "journal", "zhurnal",
}
SERVICE_PARTS = {
    "policy", "privacy", "politika", "soglasie", "offer", "oferta", "terms",
    "litsenziya", "license", "thanks", "spasibo", "cart", "korzina", "basket",
    "search", "poisk", "login", "signin", "register", "account", "lk", "cabinet",
    "sitemap", "404", "error", "feed", "rss", "amp", "print", "tag", "tags",
    "author", "avtor", "page",
}
SERVICE_WORDS = {
    "consent", "cookies", "cookie", "policy", "privacy", "oferta", "offer",
    "soglasie", "terms", "sitemap", "unsubscribe",
    # сверх набора коммерческого слоя — русские адреса юридических страниц
    "politika", "konfidencialnosti", "konfidentsialnosti", "soglashenie", "polzovatelskoe",
}
# Внутри раздела статей это листинги, а не статьи (в каталоге магазина «category» — коммерция).
LISTING_PARTS = {"category", "categories", "rubrika", "rubriki", "kategoriya", "kategorii", "tag", "tags",
                 "page", "author", "avtor", "archive", "arhiv"}
# Корни разделов статей: сам адрес раздела — лента (Прочее), а не статья и не продающая страница.
LISTING_ROOTS = {"blog", "news", "novosti", "article", "articles", "stati", "statya", "post", "posts",
                 "publikacii", "journal", "zhurnal"}
_PAGE_Q_RE = re.compile(r"(?:^|&)(?:page|paged|p|PAGEN_\d+)=\d+", re.I)
# Вложенная карта записей блога/новостей (WordPress `post-sitemap.xml`, `news-sitemap.xml`) — как
# `_POSTS_MAP_RE` у site_facts: её адреса без другого признака считаем статьями (посты в корне адреса).
POSTS_MAP_RE = re.compile(r"(?i)(?:^|[/_-])(?:posts?|blog|news|novost[a-z]*|articles?|stat(?:i|ya|yi|ji|ia)(?!c)[a-z]*)"
                          r"(?:[_-]?sitemap[^/]*|[_-]\d+|)\.xml(?:\.gz)?$")
_FILE_RE = re.compile(r"(?i)\.(?:jpe?g|png|gif|webp|svg|pdf|docx?|xlsx?|zip|rar|mp4|mp3|txt|js|css)$")


# ─── адреса ──────────────────────────────────────────────────────────────────
def host_key(host: str) -> str:
    h = (host or "").rpartition("@")[2].partition(":")[0].strip().strip(".").lower()
    if h.startswith("www."):
        h = h[4:]
    try:
        return h.encode("idna").decode("ascii") if h else ""
    except UnicodeError:
        return h


def norm_path(url: str) -> str:
    """Адрес → путь для сравнения: без хоста, запроса, «/» и «.html» в конце, в нижнем регистре
    (как `_norm_path` командного центра — журнал и карта сходятся по нему)."""
    u = str(url or "")
    p = urllib.parse.urlsplit(u).path if "://" in u else u.split("?")[0].split("#")[0]
    p = urllib.parse.unquote(p).strip().lower().rstrip("/")
    for tail in (".html", ".htm", ".php"):
        if p.endswith(tail):
            p = p[: -len(tail)]
            break
    return p or "/"


def _parts(path: str) -> list[str]:
    return [s for s in path.strip("/").split("/") if s]


def _under(path: str, prefix: str) -> bool:
    return path == prefix or path.startswith(prefix + "/")


# ─── чтение карты ────────────────────────────────────────────────────────────
class _Clock:
    def __init__(self, deadline: float):
        self.end = time.monotonic() + deadline

    def left(self) -> float:
        return self.end - time.monotonic()


def http_get(url: str, timeout: float = TIMEOUT, max_bytes: int = MAX_BYTES) -> tuple[int, bytes, str]:
    """(код, тело, итоговый адрес). Сетевой сбой — код 0 и текст ошибки вместо тела."""
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/xml,text/xml,text/plain,*/*"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:  # noqa: S310 — адрес своего сайта
            body = r.read(max_bytes + 1)
            return r.status, body[:max_bytes], r.geturl()
    except urllib.error.HTTPError as e:
        return e.code, b"", url
    except Exception as e:  # noqa: BLE001 — нет сети, таймаут, сертификат: пишем словами
        return 0, str(getattr(e, "reason", None) or e).encode("utf-8", "replace"), url


def _unpack(body: bytes) -> str:
    if body[:2] == b"\x1f\x8b":
        try:
            body = gzip.decompress(body)[:MAX_BYTES]
        except (OSError, EOFError):
            return ""
    return body.decode("utf-8", "replace")


_BLOCK_RE = re.compile(r"<(?:\w+:)?(url|sitemap)\b[^>]*>(.*?)</(?:\w+:)?\1\s*>", re.I | re.S)
_LOC_RE = re.compile(r"<(?:\w+:)?loc\b[^>]*>(.*?)</(?:\w+:)?loc\s*>", re.I | re.S)
_LASTMOD_RE = re.compile(r"<(?:\w+:)?lastmod\b[^>]*>(.*?)</(?:\w+:)?lastmod\s*>", re.I | re.S)


def _text(raw: str) -> str:
    raw = raw.strip()
    if raw.startswith("<![CDATA[") and raw.endswith("]]>"):
        raw = raw[9:-3]
    return html.unescape(raw).strip()


def parse_sitemap(text: str) -> tuple[str, list[tuple[str, str]]]:
    """('index' | 'urlset' | '', [(адрес, lastmod)]). Разбор терпит кривой XML: регулярками
    по блокам <url>/<sitemap>, без загрузки внешних сущностей."""
    if not text:
        return "", []
    head = text[:4000].lower()
    kind = "index" if "<sitemapindex" in head or re.search(r"<\w+:sitemapindex", head) else (
        "urlset" if "<urlset" in head or re.search(r"<\w+:urlset", head) else "")
    rows = []
    for tag, body in _BLOCK_RE.findall(text):
        if (tag.lower() == "sitemap") != (kind == "index"):
            continue
        m = _LOC_RE.search(body)
        if not m:
            continue
        loc = _text(m.group(1))
        lm = _LASTMOD_RE.search(body)
        rows.append((loc, _text(lm.group(1))[:10] if lm else ""))
    if not kind and rows:
        kind = "urlset"
    return kind, rows


def robots_sitemaps(base: str, get=None, timeout: float = TIMEOUT) -> list[str]:
    get = get or http_get
    code, body, _ = get(base + "/robots.txt", timeout=timeout, max_bytes=512 * 1024)
    if code != 200:
        return []
    out = []
    for ln in body.decode("utf-8", "replace").splitlines():
        if ln.strip().lower().startswith("sitemap:"):
            u = ln.split(":", 1)[1].strip()
            if u.startswith(("http://", "https://")) and u not in out:
                out.append(u)
    return out


def read_sitemaps(base: str, hint: str = "", *, get=None, max_urls: int = MAX_URLS,
                  max_files: int = MAX_FILES, deadline: float = DEADLINE) -> dict:
    """Все адреса карты сайта: {"rows": [(адрес, lastmod)], "sitemaps": [...], "errors": [...],
    "capped": bool, "foreign": n}. Ничего не прочитано — rows пуст, errors говорит почему."""
    get = get or http_get
    base = base.rstrip("/")
    own = host_key(urllib.parse.urlsplit(base).netloc)
    clock = _Clock(deadline)
    seen_files: set[str] = set()
    used: list[str] = []
    errors: list[str] = []
    rows: list[tuple] = []
    seen_urls: set[str] = set()
    state = {"capped": False, "foreign": 0, "files": 0}

    def pull(url: str, depth: int = 0, posts: bool = False) -> None:
        if url in seen_files or state["capped"]:
            return
        if len(seen_files) >= max_files:
            state["capped"] = True
            return
        left = clock.left()
        if left <= 1:
            state["capped"] = True
            errors.append("время на чтение карты вышло")
            return
        seen_files.add(url)
        code, body, final = get(url, timeout=min(TIMEOUT, left))
        if code != 200:
            errors.append("%s — %s" % (url, ("ответ %d" % code) if code else (body.decode("utf-8", "replace")[:120] or "нет ответа")))
            return
        kind, items = parse_sitemap(_unpack(body))
        if not kind:
            errors.append("%s — это не карта сайта" % url)
            return
        used.append(url)
        if kind == "index":
            for loc, _lm in items:
                if depth < 3:
                    kid = urllib.parse.urljoin(final, loc)
                    pull(kid, depth + 1, bool(POSTS_MAP_RE.search(urllib.parse.urlsplit(kid).path)))
            return
        for loc, lm in items:
            if not loc.startswith(("http://", "https://")):
                loc = urllib.parse.urljoin(base + "/", loc)
            if own and host_key(urllib.parse.urlsplit(loc).netloc) != own:
                state["foreign"] += 1
                continue
            key = loc.split("#", 1)[0]
            if key in seen_urls:
                continue
            if len(rows) >= max_urls:
                state["capped"] = True
                return
            seen_urls.add(key)
            rows.append((key, lm, 1) if posts else (key, lm))

    cands = robots_sitemaps(base, get=get, timeout=min(TIMEOUT, max(1, clock.left())))
    for extra in (base + "/sitemap.xml", hint):
        if extra and extra not in cands:
            cands.append(extra)
    for sm in cands:
        pull(sm)
    if not rows:
        pull(base + "/sitemap_index.xml")
    return {"rows": rows, "sitemaps": used, "errors": errors, "capped": state["capped"], "foreign": state["foreign"]}


# ─── разбор на группы ───────────────────────────────────────────────────────
class Knowledge:
    """Что завод знает о своих адресах. Всё необязательно: пусто — работают шаблоны адреса.

    prefixes   — разделы статей ('blog', 'stati'); пустая строка-префикс не передаётся
    articles   — {путь статьи (norm_path): дата выхода 'ГГГГ-ММ-ДД' | None} из журнала завода
    slugs      — слаги файлов статей (сайты, где статьи лежат в корне адреса)
    commercial — пути продающих страниц из реестра ключей (type commercial/specialty)
    """

    def __init__(self, prefixes=(), articles=None, slugs=(), commercial=(), root_articles=False):
        self.prefixes = sorted({"/" + p.strip("/").lower() for p in prefixes if p and p.strip("/")}, key=len, reverse=True)
        self.articles = {norm_path(k): v for k, v in (articles or {}).items()}
        self.slugs = {s.lower() for s in slugs if s}
        self.commercial = {norm_path(x) for x in commercial if x}
        self.root_articles = root_articles


def classify(url: str, kn: Knowledge, posts: bool = False) -> tuple[str, str]:
    """(группа, почему): группа — commercial | articles | other; почему — factory | prefix | pattern | rest.
    posts — адрес пришёл из карты записей блога (post-sitemap.xml)."""
    path = norm_path(url)
    query = urllib.parse.urlsplit(url).query
    parts = _parts(path)
    if path in kn.commercial:
        return "commercial", "factory"
    if path in kn.articles:
        return "articles", "factory"
    if _FILE_RE.search(path) or (query and _PAGE_Q_RE.search(query)):
        return "other", "pattern"
    # Раздел статей завода — раньше служебных слов: статья «что такое оферта» остаётся статьёй.
    for pre in kn.prefixes:
        if _under(path, pre):
            rest = _parts(path[len(pre):])
            if not rest or LISTING_PARTS & set(rest):
                return "other", "prefix"
            return "articles", "prefix"
    if parts and (SERVICE_PARTS & set(parts) or
                  SERVICE_WORDS & {w for seg in parts for w in seg.replace("_", "-").split("-") if w}):
        return "other", "pattern"
    if kn.root_articles and parts and parts[-1] in kn.slugs:
        return "articles", "factory"
    for i, seg in enumerate(parts):
        if seg in INFO_PARTS:
            rest = parts[i + 1:]
            if not rest:
                if seg in LISTING_ROOTS:
                    return "other", "pattern"     # /blog/, /news/ — лента раздела
                continue                          # /o-shkole/faq/ — страница, а не раздел статей
            if LISTING_PARTS & set(rest):
                return "other", "pattern"
            return "articles", "pattern"
    if posts and parts:
        return "articles", "pattern"
    return "commercial", "rest"


def _date(s) -> str | None:
    m = re.match(r"(\d{4}-\d{2}-\d{2})", str(s or ""))
    return m.group(1) if m else None


def _lastmod_trusted(lms: list, size: int, since: str) -> bool:
    """Карта, где почти у всех страниц группы свежая дата, ставит <lastmod> «сейчас» (Next.js
    `lastModified: new Date()` у страниц услуг) — новизны он не говорит."""
    lms = [d for d in lms if d]
    return not (size >= 10 and len(lms) >= 0.8 * size and sum(1 for d in lms if d >= since) >= 0.8 * size)


def group_rows(rows, kn: Knowledge, *, first_seen=None, baseline: str | None = None,
               new_days: int = NEW_DAYS, today: dt.date | None = None, fetched_day: str | None = None) -> dict:
    """Адреса → группы с «новыми за new_days». Новая — вышла по журналу завода, впервые появилась
    в карте (first_seen — {адрес: день}, из кэша; baseline — день первого чтения карты: всё, что
    было в ней тогда, по появлению новым не считается) или обновлена по <lastmod>, если группе
    этой даты можно верить."""
    today = today or dt.date.today()
    since = (today - dt.timedelta(days=max(0, new_days))).isoformat()
    out = {gid: {"id": gid, "title": title, "urls": [], "new": []} for gid, title in GROUPS}
    how = {"factory": 0, "prefix": 0, "pattern": 0, "rest": 0}
    first_seen = first_seen or {}
    sorted_rows = {gid: [] for gid, _t in GROUPS}
    for row in rows:
        url, lm = row[0], (row[1] if len(row) > 1 else "")
        gid, why = classify(url, kn, posts=bool(len(row) > 2 and row[2]))
        how[why] += 1
        sorted_rows[gid].append((url, _date(lm)))
    # Дата чтения карты у десятка адресов сразу — это «сейчас» генератора карты, а не правка
    # страницы: такой дате не верим ни в одной группе (у guitardo.ru — услуги, политика, оферта).
    day = fetched_day or today.isoformat()
    stamped = set()
    if sum(1 for r in rows if len(r) > 1 and _date(r[1]) == day) >= 10:
        for gid in sorted_rows:
            if any(d == day for _u, d in sorted_rows[gid]):
                stamped.add(gid)
            sorted_rows[gid] = [(u, None if d == day else d) for u, d in sorted_rows[gid]]
    trust = {}
    for gid, items in sorted_rows.items():
        trust[gid] = gid not in stamped and _lastmod_trusted([d for _u, d in items], len(items), since)
        g = out[gid]
        for url, lm in items:
            g["urls"].append(url)
            pub = kn.articles.get(norm_path(url))
            seen = first_seen.get(url)
            if (pub and pub >= since) or (seen and baseline and seen > baseline and seen >= since) \
                    or ((trust[gid] or gid in stamped) and lm and lm >= since):
                g["new"].append(url)
    return {"groups": [out[g] for g, _t in GROUPS], "how": how,
            "lastmod_ok": all(trust[g] for g, items in sorted_rows.items() if items),
            "lastmod_untrusted": [out[g]["title"] for g, items in sorted_rows.items() if items and not trust[g]],
            "missing_articles": len(set(kn.articles) - {norm_path(r[0]) for r in rows}), "new_days": new_days}


# ─── кэш и сборка блока ─────────────────────────────────────────────────────
def load_cache(path: str) -> dict:
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) and data.get("schema") == SCHEMA else {}
    except (OSError, ValueError):
        return {}


def save_cache(path: str, data: dict) -> None:
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=os.path.dirname(path) or ".",
                                     prefix=".site-links-", suffix=".tmp", delete=False) as f:
        tmp = f.name
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, path)


def _age_h(iso: str | None, now: dt.datetime) -> float | None:
    try:
        t = dt.datetime.fromisoformat(str(iso))
    except (TypeError, ValueError):
        return None
    if t.tzinfo is None:
        t = t.replace(tzinfo=now.tzinfo)
    return (now - t).total_seconds() / 3600


def collect(base: str, kn: Knowledge, cache_path: str, *, hint: str = "", network: bool = True,
            refresh: bool = False, new_days: int = NEW_DAYS, get=None, now: dt.datetime | None = None,
            max_urls: int = MAX_URLS) -> dict:
    """Блок «Ссылки сайта». Карта читается не чаще раза в TTL_H часов (refresh — сейчас),
    после сбоя — не раньше чем через RETRY_H; без сети (network=False) — только кэш.
    Ничего не прочитано и кэша нет — {"source": "none", "note": "…словами…"}."""
    now = now or dt.datetime.now().astimezone()
    base = (base or "").strip().rstrip("/")
    if not base.startswith(("http://", "https://")):
        return {"source": "none", "note": "не задан адрес сайта (site.base_url в site.config.yml)"}
    cache = load_cache(cache_path)
    if cache and host_key(urllib.parse.urlsplit(cache.get("base") or "").netloc) != host_key(urllib.parse.urlsplit(base).netloc):
        cache = {}
    age = _age_h(cache.get("fetched_at"), now)
    failed = _age_h(cache.get("failed_at"), now)
    due = refresh or age is None or age >= TTL_H
    if due and not refresh and failed is not None and failed < RETRY_H and cache.get("failed_at", "") > cache.get("fetched_at", ""):
        due = False
    note = None
    if due and network:
        got = read_sitemaps(base, hint, get=get, max_urls=max_urls)
        stamp = now.isoformat(timespec="seconds")
        if got["rows"]:
            day = now.date().isoformat()
            prev = cache.get("first_seen") or {}
            baseline = cache.get("baseline") or day
            first = {r[0]: prev.get(r[0]) or day for r in got["rows"]}
            cache = {"schema": SCHEMA, "base": base, "fetched_at": stamp, "baseline": baseline,
                     "rows": [list(r) for r in got["rows"]], "first_seen": first, "sitemaps": got["sitemaps"],
                     "errors": got["errors"][:5], "capped": got["capped"], "foreign": got["foreign"]}
        else:
            why = "; ".join(got["errors"][:3]) or "в карте нет адресов"
            cache = dict(cache, schema=SCHEMA, base=base, failed_at=stamp, fail_note=why)
            note = "Карта сайта сейчас не открылась (%s)." % why
        try:
            save_cache(cache_path, cache)
        except OSError:
            pass
    elif due and not network:
        note = "Собрано без сети — список из прошлого чтения карты." if cache.get("rows") else None
    if not cache.get("rows"):
        why = cache.get("fail_note") or ("собрано без сети, карта ещё не читалась" if not network else "")
        return {"source": "none", "note": "Карта сайта не прочитана%s. Проверьте, что %s/sitemap.xml открывается в браузере; "
                "командный центр попробует снова через %d ч." % ((" — " + why) if why else "", base, RETRY_H)}
    if note and cache.get("fetched_at"):
        note += " Показываю список от %s." % str(cache["fetched_at"])[:16].replace("T", " ")
    rows = [tuple(r) for r in cache["rows"] if r]
    res = group_rows(rows, kn, first_seen=cache.get("first_seen"), baseline=cache.get("baseline"),
                     new_days=new_days, today=now.date(), fetched_day=str(cache.get("fetched_at") or "")[:10] or None)
    res.update(source="sitemap", total=len(rows), sitemaps=cache.get("sitemaps") or [],
               fetched_at=cache.get("fetched_at"), capped=bool(cache.get("capped")),
               cap=max_urls, foreign=cache.get("foreign") or 0, note=note)
    return res


def lines(res: dict, group: str = "all", new_only: bool = False) -> list[str]:
    """Адреса блока списком: группа commercial | articles | other | all."""
    out = []
    for g in res.get("groups") or []:
        if group in ("all", g["id"]):
            out += g["new"] if new_only else g["urls"]
    return out
