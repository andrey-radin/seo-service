#!/usr/bin/env python3
"""Расширение семантики: сид → длинный хвост с РЕАЛЬНОЙ частотностью (XMLRiver Wordstat New).

Зачем отдельный модуль. `freq.py` умеет только МЕРИТЬ частоту уже известных фраз, а
`serp.py` — снимать выдачу. Звена «взять маркер и получить из него сотню живых фраз»
в стеке не было: сбор шёл через Yandex Cloud `topRequests`, у которого квота
**100 запросов в ЧАС, общая на все SEO-сайты**. Когда очередь тем кончается сразу
на нескольких сайтах, эта квота — стена: добрать семь ниш за вечер по ней нельзя.

XMLRiver отдаёт то же самое без квоты за 0,025 ₽ за сид:
`wordstat/new/json&pagetype=words` — вкладка «Слова», в ответе два массива

  • `popular`      — фразы, ВКЛЮЧАЮЩИЕ сид (левая колонка Wordstat) — длинный хвост;
  • `associations` — «похожие запросы» (правая колонка) — соседние маркеры.

У каждой фразы есть `value` — базовая частотность, ту же самую до единицы отдаёт
Yandex Cloud (сверено 19.08.2026 в freq.py). То есть один вызов = и фразы, и спрос:
отдельно мерить частотность добранного НЕ НУЖНО, это экономит платный шаг.

Правило то же, что во всём стеке: **пустой ответ никогда не считается нулём**.
Не смогли расширить сид — сид уходит в `failed`, а не в «спроса нет».

Использование в коде:
    from expand import expand
    core = expand(["охрана труда", "соут"])       # {фраза: {"freq":…, "kind":…, "seeds":[…]}}

CLI:
    python3 expand.py "охрана труда" "соут"
    python3 expand.py --in seeds.txt --out core.json --min-freq 50
    python3 expand.py --in seeds.txt --out core.json --kind popular   # только длинный хвост
    python3 expand.py --stats

Ключи (значения НЕ здесь): XMLRIVER_USER + XMLRIVER_KEY — переменные окружения. Бюджет и журнал трат общие с freq.py (~/.seo-freq/spend.json).
"""
from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).resolve().parent))

import os  # noqa: E402

from freq import (  # noqa: E402
    HOME_DIR, REGION_RU, RUB_PER_XMLRIVER, _record_spend,
    daily_rub_limit, normalize, project_name, rub_room,
)

CACHE_PATH = HOME_DIR / "expand.json"
MAX_RETRIES = 4
DEFAULT_JOBS = 1


# ── кэш раскрытий ────────────────────────────────────────────────────────────
def load_cache() -> dict:
    try:
        return json.loads(CACHE_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}


def save_cache(cache: dict) -> None:
    HOME_DIR.mkdir(parents=True, exist_ok=True)
    tmp = CACHE_PATH.with_suffix(".tmp")
    tmp.write_text(json.dumps(cache, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(CACHE_PATH)


def _key(seed: str, region: int) -> str:
    return f"{normalize(seed)}|{region}"


# ── провайдер ────────────────────────────────────────────────────────────────
def _fetch_words(seed: str, region: int) -> dict | None:
    """Сырой ответ вкладки «Слова». None = не смогли (НЕ «пусто»)."""
    user = (os.environ.get("XMLRIVER_USER") or "").strip()
    key = (os.environ.get("XMLRIVER_KEY") or "").strip()
    if not user or not key:
        print("  [expand] нет XMLRIVER_USER/XMLRIVER_KEY — расширять нечем")
        return None
    url = (f"https://xmlriver.com/wordstat/new/json?user={user}&key={key}"
           f"&query={quote(seed)}&regions={region}&device=&pagetype=words")
    for attempt in range(MAX_RETRIES):
        try:
            with urllib.request.urlopen(url, timeout=90) as r:
                raw = r.read().decode("utf-8", "replace")
        except Exception as e:  # noqa: BLE001
            time.sleep(2 * (attempt + 1))
            if attempt == MAX_RETRIES - 1:
                print(f"  [expand] сеть на «{seed}»: {type(e).__name__}")
            continue
        # ⚠️ Пустой баланс приходит текстом в теле, а не HTTP-ошибкой (как в freq.py).
        if "закончились деньги" in raw:
            print("  [expand] на счету XMLRiver закончились деньги — стоп")
            raise SystemExit(2)
        if "Выполните перезапрос" in raw or "<error" in raw:
            time.sleep(3 * (attempt + 1))
            continue
        try:
            data = json.loads(raw)
        except json.JSONDecodeError:
            print(f"  [expand] не JSON на «{seed}»: {raw[:120]}")
            return None
        if isinstance(data, dict) and data.get("error"):
            print(f"  [expand] ошибка {data.get('code')}: {data.get('error')}")
            return None
        _record_spend(xr=1, rub=RUB_PER_XMLRIVER)
        return data
    print(f"  [expand] «{seed}»: не раскрылся за {MAX_RETRIES} попыток")
    return None


def _rows(data: dict, arr: str) -> list[tuple[str, int]]:
    out = []
    for item in (data.get(arr) or []):
        text = (item.get("text") or "").strip()
        try:
            val = int(str(item.get("value", "")).replace(" ", ""))
        except (TypeError, ValueError):
            continue
        if text:
            out.append((text, val))
    return out


# ── публичный API ────────────────────────────────────────────────────────────
def expand(seeds, *, region: int = REGION_RU, kinds=("popular", "associations"),
           use_cache: bool = True, jobs: int = DEFAULT_JOBS,
           progress: bool = True) -> dict[str, dict]:
    """{фраза: {"freq": int, "kind": "popular|association", "seeds": [сид, …]}}.

    Сид, который не раскрылся, в результат не попадает и логируется — иначе
    «не смогли» замаскировалось бы под «ниша исчерпана».
    """
    seeds = [s.strip() for s in seeds if s and s.strip() and not s.strip().startswith("#")]
    cache = load_cache() if use_cache else {}

    todo = [s for s in seeds if _key(s, region) not in cache]
    room = rub_room()
    if room != float("inf") and len(todo) * RUB_PER_XMLRIVER > room:
        cut = int(room / RUB_PER_XMLRIVER)
        print(f"  [expand] дневной лимит {daily_rub_limit()} ₽ на «{project_name()}»: "
              f"раскрываю {cut} сидов из {len(todo)}")
        todo = todo[:cut]

    if todo:
        if progress:
            print(f"  [expand] раскрываю {len(todo)} сидов "
                  f"(~{len(todo) * RUB_PER_XMLRIVER:.2f} ₽), {len(seeds) - len(todo)} из кэша")
        with ThreadPoolExecutor(max_workers=jobs) as pool:
            for seed, data in zip(todo, pool.map(lambda s: _fetch_words(s, region), todo)):
                if data is None:
                    continue
                cache[_key(seed, region)] = {
                    "popular": _rows(data, "popular"),
                    "associations": _rows(data, "associations"),
                }
        if use_cache:
            save_cache(cache)

    out: dict[str, dict] = {}
    failed = []
    for seed in seeds:
        entry = cache.get(_key(seed, region))
        if entry is None:
            failed.append(seed)
            continue
        for arr, kind in (("popular", "popular"), ("associations", "association")):
            if kind not in kinds and arr not in kinds:
                continue
            for text, val in entry.get(arr, []):
                norm = normalize(text)
                rec = out.setdefault(norm, {"freq": val, "kind": kind, "seeds": []})
                # частотность одной фразы у разных сидов совпадает; берём максимум
                # на случай, если один из ответов пришёл усечённым
                rec["freq"] = max(rec["freq"], val)
                if seed not in rec["seeds"]:
                    rec["seeds"].append(seed)
    if failed:
        print(f"  [expand] НЕ раскрылись {len(failed)} сидов (это не «нет спроса»): "
              + ", ".join(failed[:5]) + ("…" if len(failed) > 5 else ""))
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description="Расширение семантики через XMLRiver Wordstat")
    ap.add_argument("seeds", nargs="*")
    ap.add_argument("--in", dest="infile", help="файл сидов, по одному на строку")
    ap.add_argument("--out", help="куда положить JSON результата")
    ap.add_argument("--region", type=int, default=REGION_RU)
    ap.add_argument("--min-freq", type=int, default=0)
    ap.add_argument("--kind", choices=["popular", "associations", "both"], default="both")
    ap.add_argument("--jobs", type=int, default=DEFAULT_JOBS)
    ap.add_argument("--no-cache", action="store_true")
    ap.add_argument("--stats", action="store_true", help="что уже лежит в кэше раскрытий")
    a = ap.parse_args()

    if a.stats:
        cache = load_cache()
        phrases = sum(len(v.get("popular", [])) + len(v.get("associations", []))
                      for v in cache.values())
        print(f"кэш раскрытий: {len(cache)} сидов, {phrases} фраз → {CACHE_PATH}")
        return 0

    seeds = list(a.seeds)
    if a.infile:
        seeds += Path(a.infile).read_text(encoding="utf-8").splitlines()
    if not seeds:
        ap.error("нужны сиды: аргументами или --in файл")

    kinds = ("popular", "associations") if a.kind == "both" else (a.kind,)
    res = expand(seeds, region=a.region, kinds=kinds, use_cache=not a.no_cache, jobs=a.jobs)
    res = {k: v for k, v in res.items() if v["freq"] >= a.min_freq}
    ranked = dict(sorted(res.items(), key=lambda kv: -kv[1]["freq"]))

    if a.out:
        Path(a.out).write_text(json.dumps(ranked, ensure_ascii=False, indent=1),
                               encoding="utf-8")
        print(f"{len(ranked)} фраз → {a.out}")
    else:
        for ph, rec in list(ranked.items())[:60]:
            print(f"{rec['freq']:>9}  {ph}")
        print(f"— всего {len(ranked)} фраз")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
