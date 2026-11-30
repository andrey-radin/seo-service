#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Индекс Google по каждой статье завода — URL Inspection API Search Console.

Для круга «из всех статей завода сколько в индексе Яндекса и Google» в командном центре.
Вебмастер Яндекса отдаёт список страниц в поиске целиком, у Google такого списка нет —
спрашиваем каждую статью. Это та же проверка, что у командного центра Кости Васина и у
командного центра внутри завода (с версии 1.27.11).

Ключи — у каждой установки завода свои, в её .env (раздел «Вебмастер и Search Console»
в KEYS.md пакета завода): GSC_OAUTH_REFRESH_TOKEN + GSC_OAUTH_CLIENT_ID +
GSC_OAUTH_CLIENT_SECRET, либо сервисный аккаунт GSC_SERVICE_ACCOUNT_JSON /
GSC_SERVICE_ACCOUNT_FILE. Ресурс — GSC_SITE_URL или ресурс сайта из списка Search Console
(sc-domain:сайт, https://сайт/).

Квота Google — 2000 проверок в сутки на ресурс, а одна проверка идёт ~7 секунд. Поэтому:
  • кэш: «в индексе» перепроверяем раз в 14 дней, «не в индексе» — раз в 3 дня;
  • за сборку на сайт не больше G_MAX_NEW проверок — первыми те, которых ещё ни разу не
    спрашивали, потом самые давние;
  • потолок времени G_BUDGET_S — ОДИН на всю сборку, на все сайты. Проверки всех сайтов
    идут одной очередью вперемешку — по адресу от каждого сайта по кругу, — так что сайт
    на тысячу статей не съедает время сайта на двадцать: пока у маленького есть что
    проверять, он получает свою долю, а когда он закончил, его доля уходит большим.
Что не успели — проверим в следующую сборку; круг честно пишет «проверил N из M».
"""
from __future__ import annotations

import concurrent.futures as cf
import datetime as dt
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request

G_RECHECK_DAYS = 14       # «в индексе» перепроверяем раз в две недели
G_RECHECK_MISS_DAYS = 3   # «не в индексе» — раз в три дня
G_MAX_URLS = 1500         # больше статей сайта за раз не смотрим (квота 2000/сутки на ресурс)
G_MAX_NEW = 400           # проверок на сайт за сборку — остальные в следующие сборки
G_BUDGET_S = 120          # потолок на ВСЮ сборку, все сайты вместе: проверка ~7 с, ждём ответа, а не квоту
G_WORKERS = 10
UA = {"User-Agent": "komandnyy-centr/1.0"}
API = "https://searchconsole.googleapis.com"


class _Late(Exception):
    pass


class NoAccess(Exception):
    """Ключей нет или Google их не принял — текст для владельца в args[0]."""


def token(env, seo_agent_dir):
    """Access-токен Search Console. env(имя) → значение из .env установки."""
    rt, cid, cs = env("GSC_OAUTH_REFRESH_TOKEN"), env("GSC_OAUTH_CLIENT_ID"), env("GSC_OAUTH_CLIENT_SECRET")
    if rt and cid and cs:
        body = urllib.parse.urlencode({"client_id": cid, "client_secret": cs, "refresh_token": rt,
                                       "grant_type": "refresh_token"}).encode()
        try:
            with urllib.request.urlopen("https://oauth2.googleapis.com/token", body, timeout=30) as r:
                return json.load(r)["access_token"]
        except urllib.error.HTTPError as e:
            raise NoAccess("Google не принял ключ Search Console (HTTP %d) — перевыпустить "
                           "GSC_OAUTH_REFRESH_TOKEN, раздел «Вебмастер и Search Console» в KEYS.md завода" % e.code)
        except Exception as e:  # noqa: BLE001
            raise NoAccess("Google не ответил: %s" % type(e).__name__)
    blob, path = env("GSC_SERVICE_ACCOUNT_JSON"), env("GSC_SERVICE_ACCOUNT_FILE")
    if not blob and not path:
        raise NoAccess("нет ключей Search Console (GSC_OAUTH_* в .env завода, см. KEYS.md)")
    try:
        from google.oauth2 import service_account  # noqa: WPS433 — есть в окружении завода
        from google.auth.transport.requests import Request  # noqa: WPS433
    except ImportError:
        raise NoAccess("для сервисного аккаунта запускай сборку питоном завода (venv-python)")
    scopes = ["https://www.googleapis.com/auth/webmasters"]
    try:
        if blob:
            creds = service_account.Credentials.from_service_account_info(json.loads(blob), scopes=scopes)
        else:
            p = path if os.path.isabs(path) else os.path.join(seo_agent_dir, path)
            creds = service_account.Credentials.from_service_account_file(p, scopes=scopes)
        creds.refresh(Request())
        return creds.token
    except Exception as e:  # noqa: BLE001
        raise NoAccess("сервисный аккаунт Search Console не сработал: %s" % type(e).__name__)


def _get(tok, url):
    req = urllib.request.Request(url, headers={"Authorization": "Bearer " + tok})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def site_property(tok, domain, explicit=None):
    """Ресурс Search Console этого сайта или None."""
    try:
        sites = {s["siteUrl"] for s in _get(tok, "https://www.googleapis.com/webmasters/v3/sites").get("siteEntry", [])
                 if s.get("permissionLevel") != "siteUnverifiedUser"}
    except Exception:  # noqa: BLE001
        return explicit or None
    if explicit:
        return explicit if explicit in sites else None
    for p in ("sc-domain:" + domain, "https://%s/" % domain, "https://www.%s/" % domain,
              "http://%s/" % domain, "http://www.%s/" % domain):
        if p in sites:
            return p
    return None


def inspect_url(tok, prop, url):
    """Вердикт Google по одному адресу: PASS — в индексе, остальное — нет."""
    body = json.dumps({"inspectionUrl": url, "siteUrl": prop, "languageCode": "ru"}).encode()
    req = urllib.request.Request(API + "/v1/urlInspection/index:inspect", data=body,
                                 headers={"Authorization": "Bearer " + tok, "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        res = json.load(r)
    return ((res.get("inspectionResult") or {}).get("indexStatusResult") or {}).get("verdict") or "UNKNOWN"


def due(urls, cache, today):
    """Что проверить сегодня: кэш протух или адреса не спрашивали ни разу. Первыми —
    не спрошенные, потом самые давние; не больше G_MAX_NEW на сайт."""
    todo = []
    for u in urls[:G_MAX_URLS]:
        c = cache.get(u)
        if c and c.get("at"):
            try:
                age = (today - dt.date.fromisoformat(c["at"])).days
            except ValueError:
                age = 99
            if age < (G_RECHECK_DAYS if c.get("v") == "PASS" else G_RECHECK_MISS_DAYS):
                continue
        todo.append(u)
    todo.sort(key=lambda u: (cache.get(u) or {}).get("at") or "")
    return todo[:G_MAX_NEW]


def run(jobs, today, budget_s=None, workers=None, clock=time.monotonic):
    """Проверки всех сайтов сборки — одной очередью и одним потолком времени.

    jobs — [{"todo": [адреса], "cache": {адрес: {v, at}}, "inspect": функция(адрес)}];
    кэш каждого сайта дополняется на месте, в job["failed"] — сколько адресов Google не
    ответил (квота, сеть). Очередь — вперемешку по кругу: первый адрес первого сайта,
    первый адрес второго, … второй адрес первого — так большой сайт не съедает потолок.
    → сколько адресов проверено за сборку."""
    budget_s = G_BUDGET_S if budget_s is None else budget_s
    queue, depth = [], max((len(j.get("todo") or ()) for j in jobs), default=0)
    for i in range(depth):
        for j in jobs:
            if i < len(j.get("todo") or ()):
                queue.append((j, j["todo"][i]))
    for j in jobs:
        j["failed"] = 0
    if not queue:
        return 0
    deadline = clock() + budget_s

    def check(job, u):
        if clock() > deadline:
            raise _Late
        return job["inspect"](u)
    done = 0
    with cf.ThreadPoolExecutor(max_workers=workers or G_WORKERS) as ex:
        futs = {ex.submit(check, j, u): (j, u) for j, u in queue}
        for f in cf.as_completed(futs):
            j, u = futs[f]
            try:
                j["cache"][u] = {"v": f.result(), "at": today.isoformat()}
                done += 1
            except _Late:
                pass
            except Exception:  # noqa: BLE001 — квота/сеть: адрес остаётся непроверенным
                j["failed"] += 1
    return done


def count(urls, cache):
    """(в индексе, проверено) по списку адресов сайта."""
    checked = [u for u in urls[:G_MAX_URLS] if (cache.get(u) or {}).get("v")]
    return sum(1 for u in checked if cache[u]["v"] == "PASS"), len(checked)


def indexed(tok, prop, urls, cache, today, inspect=None):
    """Один сайт целиком: (в индексе, проверено, всего, не ответил). inspect — подмена
    проверки (тесты). Сборка всех сайтов идёт через due() + run() + count()."""
    job = {"todo": due(urls, cache, today), "cache": cache,
           "inspect": inspect or (lambda u: inspect_url(tok, prop, u))}
    run([job], today)
    go, checked = count(urls, cache)
    return go, checked, len(urls[:G_MAX_URLS]), job["failed"]


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **kw):
        return None


def url_form(sample):
    """Как сайт пишет адрес статьи: со слэшем, без, с .html. Адрес с редиректом Google считает
    «не знаю», адрес без .html при canonical с .html — дублем. Смотрим редирект одной статьи,
    нет его — её canonical; по нему приводим все адреса."""
    opener = urllib.request.build_opener(_NoRedirect)
    try:
        with opener.open(urllib.request.Request(sample, headers=UA), timeout=20) as r:
            page = r.read(300000).decode("utf-8", "replace")
        m = (re.search(r'<link[^>]+rel=["\']canonical["\'][^>]*href=["\']([^"\']+)', page)
             or re.search(r'<link[^>]+href=["\']([^"\']+)["\'][^>]*rel=["\']canonical', page))
        loc = urllib.parse.urljoin(sample, m.group(1)) if m else sample
    except urllib.error.HTTPError as e:
        loc = urllib.parse.urljoin(sample, e.headers.get("Location") or "")
    except Exception:  # noqa: BLE001
        return lambda u: u
    if loc == sample + "/":
        return lambda u: u if u.endswith("/") else u + "/"
    if sample.endswith("/") and loc == sample[:-1]:
        return lambda u: u.rstrip("/")
    if loc == sample + ".html":
        return lambda u: u + ".html"
    return lambda u: u
