#!/usr/bin/env python3
"""
month_report_render — HTML месячного отчёта по сайту (orchestrator.py report, 1.31.0).

Вид — тот же единый шаблон, что у отчётов абонентам: шапка с плитками, «Что сделали»,
переходы из поиска по месяцам (Яндекс красный, Google синий), время на сайте, индекс,
позиции статей, нейроответы отдельным слайдом, заявки по визитам со входом на статью,
предложение на следующий месяц (если задано), семантика, «Что дальше», приложение со
всеми статьями и их местами.

Каждый раздел — функция блока снимка; нет блока — нет раздела. Чего нет в источниках
(ключа нет, сервис не ответил) — в отчёт не дорисовываем, а называем словами в разделе
«Чего нет в отчёте». Тексты адресованы владельцу сайта: без внутренних слов пакета.

Правки участника (не затираются обновлением завода — лежат вне кода пакета, в папке
`Отчёты/`): `Тексты.yml` (заголовки, подписи, свои заметки к разделам, свой раздел),
`Свой-стиль.css` (дописывается после стилей шаблона), `Шаблон.html` (своя обёртка
страницы с теми же {полями}), `<период>/Что-дальше.md` (план следующего месяца).
"""
from __future__ import annotations

import html
import re
from datetime import date, datetime, timedelta

MONTH_GEN = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября",
             "ноября", "декабря"]
MONTH_NOM = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь",
             "ноябрь", "декабрь"]
MONTH_PREP = {"январь": "январе", "февраль": "феврале", "март": "марте", "апрель": "апреле", "май": "мае", "июнь": "июне",
              "июль": "июле", "август": "августе", "сентябрь": "сентябре", "октябрь": "октябре", "ноябрь": "ноябре",
              "декабрь": "декабре"}
ORD = ["первый", "второй", "третий", "четвёртый", "пятый", "шестой", "седьмой", "восьмой", "девятый", "десятый",
       "одиннадцатый", "двенадцатый"]
SECTIONS = ("work", "traffic", "engagement", "index", "positions", "geo", "leads", "offer", "semantics", "plan",
            "appendix", "missing")


def e(s) -> str:
    return html.escape(str(s if s is not None else ""))


def n(v) -> str:
    if v is None:
        return "—"
    if isinstance(v, float) and not v.is_integer():
        return f"{v:,.1f}".replace(",", " ").replace(".", ",")
    return f"{int(round(v)):,}".replace(",", " ")


def plural(v, one: str, few: str, many: str) -> str:
    k = abs(int(v or 0)) % 100
    if 11 <= k <= 14:
        return many
    k %= 10
    return one if k == 1 else few if 2 <= k <= 4 else many


def growth(now, before) -> str:
    """«×10» / «+35 %» / «с нуля» — как читает владелец бизнеса."""
    if now is None:
        return ""
    if not before:
        return "с нуля" if now else ""
    r = now / before
    if r >= 2:
        return f"×{r:.0f}" if r >= 3 else f"×{r:.1f}".replace(".", ",")
    pct = (r - 1) * 100
    return f"{'+' if pct >= 0 else '−'}{abs(pct):.0f} %"


def ru_date(d: date, year=True) -> str:
    return f"{d.day} {MONTH_GEN[d.month - 1]}" + (f" {d.year}" if year else "")


def secs(v) -> str:
    if v is None:
        return "—"
    v = int(round(v))
    return f"{v // 60} мин {v % 60:02d} с" if v >= 60 else f"{v} с"


class Texts:
    """Тексты.yml участника: свои заголовки, подписи и заметки поверх стандартных."""

    def __init__(self, raw: dict | None):
        self.raw = raw if isinstance(raw, dict) else {}
        self.sec = self.raw.get("sections") if isinstance(self.raw.get("sections"), dict) else {}

    def get(self, key: str, default: str = "") -> str:
        v = self.raw.get(key)
        return str(v) if v not in (None, "") else default

    def title(self, sec: str, default: str) -> str:
        v = (self.sec.get(sec) or {}).get("title") if isinstance(self.sec.get(sec), dict) else None
        return str(v) if v else default

    def eyebrow(self, sec: str, default: str) -> str:
        v = (self.sec.get(sec) or {}).get("eyebrow") if isinstance(self.sec.get(sec), dict) else None
        return str(v) if v else default

    def note(self, sec: str) -> str:
        v = (self.sec.get(sec) or {}).get("note") if isinstance(self.sec.get(sec), dict) else None
        return f'<p class="note b">{e(v)}</p>' if v else ""


def bars_svg(points: list, h=150, color="var(--bar)") -> str:
    if not points:
        return ""
    w, top = 640, max(v for _, v in points) or 1
    slot = w / len(points)
    bw = max(6, min(36, slot * 0.6))
    out = []
    for i, (lab, v) in enumerate(points):
        bh = v / top * (h - 34)
        x = i * slot + (slot - bw) / 2
        out.append(f'<rect x="{x:.1f}" y="{h - 20 - bh:.1f}" width="{bw:.1f}" height="{bh:.1f}" rx="3" fill="{color}"/>')
        if len(points) <= 14 or i % 2 == 0:
            out.append(f'<text x="{x + bw / 2:.1f}" y="{h - 6}" text-anchor="middle" class="ax">{e(lab)}</text>')
        if i == len(points) - 1 or v == top:
            out.append(f'<text x="{x + bw / 2:.1f}" y="{h - 26 - bh:.1f}" text-anchor="middle" class="vl">{n(v)}</text>')
    return f'<svg viewBox="0 0 {w} {h}" class="chart" role="img">{"".join(out)}</svg>'


def pairs_svg(points: list, h=190) -> str:
    """Помесячные пары столбиков: [(подпись, яндекс, google)]."""
    if not points:
        return ""
    w, top = 640, max(max(a, b) for _, a, b in points) or 1
    slot = w / len(points)
    bw = max(10, min(46, slot * 0.3))
    out = []
    for i, (lab, a, b) in enumerate(points):
        x0 = i * slot + (slot - 2 * bw - 6) / 2
        for j, (v, col) in enumerate(((a, "var(--ya)"), (b, "var(--g)"))):
            bh = v / top * (h - 46)
            x = x0 + j * (bw + 6)
            out.append(f'<rect x="{x:.1f}" y="{h - 22 - bh:.1f}" width="{bw:.1f}" height="{max(bh, 1):.1f}" rx="3" fill="{col}"/>')
            out.append(f'<text x="{x + bw / 2:.1f}" y="{h - 28 - bh:.1f}" text-anchor="middle" class="vl">{n(v)}</text>')
        out.append(f'<text x="{i * slot + slot / 2:.1f}" y="{h - 6}" text-anchor="middle" class="ax">{e(lab)}</text>')
    return f'<svg viewBox="0 0 {w} {h}" class="chart" role="img">{"".join(out)}</svg>'


LEGEND = '<p class="legend"><i class="ya"></i>Яндекс <i class="g"></i>Google</p>'


def section(eyebrow: str, title: str, body: str, slide: bool = False) -> str:
    return (f'<section class="sec{" slide" if slide else ""}"><div class="keep"><div class="eyebrow">{e(eyebrow)}</div>'
            f'<h2>{e(title)}</h2></div>{body}</section>')


def per_day(m: dict, key: str, upto: date = None) -> float:
    d0 = date.fromisoformat(m["month"] + "-01")
    days = (date(d0.year + d0.month // 12, d0.month % 12 + 1, 1) - d0).days
    if m.get("partial") and upto and (upto.year, upto.month) == (d0.year, d0.month):
        days = upto.day
    return (m.get(key) or 0) / max(1, days)


def month_label(m: dict, upto: date = None) -> str:
    lab = m.get("label") or m["month"]
    if m.get("partial") and "(" not in lab and upto:
        lab += f" (1–{upto.day})"
    return lab


# ───────────────────────── разделы ─────────────────────────

def sec_traffic_monthly(tm: dict, tiles: list, T: Texts, upto: date = None) -> str:
    ms = [{**m, "label": month_label(m, upto)} for m in tm.get("months") or []]
    if not ms:
        return ""
    pts = [(m["label"].split(" (")[0], m["yandex"], m["google"]) for m in ms]
    gc = tm.get("gsc_clicks") or {}
    rows = "".join(f'<tr><td>{e(m["label"])}</td><td class="r b ya-t">{n(m["yandex"])}</td><td class="r b g-t">{n(m["google"])}</td>'
                   f'<td class="r b">{n(m["yandex"] + m["google"])}</td><td class="r">{n(round(per_day(m, "yandex", upto) + per_day(m, "google", upto), 1))}</td>'
                   + (f'<td class="r">{n(gc.get(m["month"]))}</td>' if gc else "") + "</tr>" for m in ms)
    head = ('<table><thead><tr><th>Месяц</th><th class="r">Яндекс</th><th class="r">Google</th><th class="r">Всего</th>'
            '<th class="r">В день</th>' + ('<th class="r">Google по Search Console</th>' if gc else "") + "</tr></thead><tbody>")
    last, prevm = ms[-1], (ms[-2] if len(ms) > 1 else None)
    base_note = "Считаем визиты людей, которые пришли из поиска сразу на нашу статью — по одному счётчику для обоих поисковиков. "
    gsc_note = (" Google по своим данным (Search Console) насчитывает больше переходов — его колонка справа; Метрика видит не всех: "
                "часть людей уходит до загрузки счётчика или блокирует его." if gc else "")
    if prevm and len(ms) == 2:
        # месяц запуска неполный — сравнение с ним дало бы «×48»; показываем объём
        tiles.insert(0, (n(last["yandex"] + last["google"]), "переходов из поиска на наши статьи",
                         f'{last["label"]}: Яндекс {n(last["yandex"])}, Google {n(last["google"])}', False))
        lead = f'<p class="note">{base_note}{e(prevm["label"].capitalize())} — месяц запуска, статьи только начали выходить.{gsc_note}</p>'
    elif prevm:
        a = per_day(last, "yandex", upto) + per_day(last, "google", upto)
        b = per_day(prevm, "yandex", upto) + per_day(prevm, "google", upto)
        g = growth(a, b)
        if g:
            tiles.insert(0, (g, "трафик из поиска на наши статьи",
                             f'в день: {n(round(a, 1))} ({last["label"]}) против {n(round(b, 1))} ({prevm["label"]})', False))
        lead = (f'<p class="note">{base_note}' + ("Текущий месяц ещё идёт, поэтому сравниваем визиты в день. " if last.get("partial") else "")
                + gsc_note + "</p>")
    else:
        tiles.insert(0, (n(last["yandex"] + last["google"]), "переходов из поиска на наши статьи",
                         f'{last["label"]}: Яндекс {n(last["yandex"])}, Google {n(last["google"])}', False))
        lead = f'<p class="note">{base_note}{gsc_note}</p>'
    return section(T.eyebrow("traffic", "Трафик"), T.title("traffic", "Переходы из поиска на наши статьи по месяцам"),
                   f'<div class="card">{LEGEND}{pairs_svg(pts)}</div>{lead}{head}{rows}</tbody></table>'
                   + (f'<p class="note">{e(tm["note"])}</p>' if tm.get("note") else "") + T.note("traffic"))


def sec_index(ix: dict, tiles: list, T: Texts) -> str:
    pub, ya, go = ix.get("published"), ix.get("yandex") or {}, ix.get("google") or {}
    cards = []
    if go.get("in") is not None:
        of = go.get("checked") or pub
        share = go["in"] / max(1, of)
        tiles.append((f'{n(go["in"])} из {n(of)}', "статей в индексе Google", f"{share * 100:.0f} % проверенных адресов, {e(ix.get('checked'))}", False))
        cards.append(f'<div class="card"><h3 class="g-t">Google</h3><p class="big">{n(go["in"])} <small>из {n(of)}</small></p>'
                     '<p class="sub">статей в индексе — проверили каждый адрес в Search Console</p>'
                     + (f'<p class="sub">{e(plain(go["note"]))}</p>' if go.get("note") else "") + '</div>')
    else:
        cards.append(f'<div class="card"><h3 class="g-t">Google</h3><p class="big">—</p><p class="sub">{e(plain(go.get("error")) if go.get("error") else "нет данных")}</p></div>')
    if ya.get("in") is not None:
        cards.append(f'<div class="card"><h3 class="ya-t">Яндекс</h3><p class="big">{n(ya["in"])} <small>из {n(pub)}</small></p>'
                     '<p class="sub">статей в поиске Яндекса — по Яндекс.Вебмастеру</p></div>')
    else:
        cards.append(f'<div class="card"><h3 class="ya-t">Яндекс</h3><p class="big">—</p><p class="sub">{e(plain(ya.get("error")) if ya.get("error") else "нет данных")}</p></div>')
    return section(T.eyebrow("index", "Индексация"),
                   T.title("index", f"Выпущено {n(pub)} {plural(pub or 0, 'статья', 'статьи', 'статей')}: сколько видят поисковики"),
                   f'<div class="two">{"".join(cards)}</div>'
                   '<p class="note">Новые статьи попадают в индекс за 3–14 дней, поэтому вышедшие за последние дни ещё не все в поиске.</p>'
                   + T.note("index"))


def pos_counts(rows: list, key: str) -> tuple:
    eng = "yandex" if key == "pos" else "google"
    return (sum(1 for r in rows if r.get(key) and r[key] <= 10), sum(1 for r in rows if r.get(key) and r[key] <= 3),
            sum(1 for r in rows if eng not in (r.get("unmeasured") or [])))


def _pc(v, eng, r, bold=True):
    if v:
        return f'<b>{n(v)}</b>' if bold else n(v)
    return "?" if eng in (r.get("unmeasured") or []) else "&gt;10"


def sec_positions(pos: dict, titles: dict, tiles: list, T: Texts) -> str:
    rows = pos["rows"]
    y10, y3, ym = pos_counts(rows, "pos")
    g10, g3, gm = pos_counts(rows, "google")
    tiles.append((f"{n(y10)} / {n(g10)}", "статей в топ-10 Яндекса / Google", f"в топ-3: {n(y3)} / {n(g3)}", False))
    st = (f'<div class="quad"><div class="mini ya"><b>{n(y10)}</b><span>в топ-10 Яндекса</span></div>'
          f'<div class="mini ya"><b>{n(y3)}</b><span>в топ-3 Яндекса</span></div>'
          f'<div class="mini g"><b>{n(g10)}</b><span>в топ-10 Google</span></div><div class="mini g"><b>{n(g3)}</b><span>в топ-3 Google</span></div></div>')
    top = sorted([r for r in rows if (r.get("pos") and r["pos"] <= 10) or (r.get("google") and r["google"] <= 10)],
                 key=lambda r: (min(r.get("pos") or 99, r.get("google") or 99), r.get("pos") or 99))
    tbl = ('<table class="pos"><thead><tr><th>Статья · главный запрос</th><th class="r ya-t">Яндекс</th><th class="r g-t">Google</th></tr></thead><tbody>'
           + "".join(f'<tr><td>{e(titles.get(r["url"].rstrip("/")) or r["query"])}<span class="qq">{e(r["query"])}</span></td>'
                     f'<td class="r">{_pc(r.get("pos"), "yandex", r)}</td><td class="r">{_pc(r.get("google"), "google", r)}</td></tr>' for r in top)
           + "</tbody></table>") if top else ""
    note = (f'<p class="note">Проверили {n(len(rows))} {plural(len(rows), "статью", "статьи", "статей")}: место именно этой статьи по её главному запросу в живой выдаче '
            f'(Яндекс — регион «{e(pos.get("region") or "Россия")}», Google), {e(pos.get("checked", ""))}. Яндекс ответил по {n(ym)}, Google — по {n(gm)}. '
            'Топ-10 — первая страница выдачи. Все статьи с местами — в приложении в конце отчёта.</p>')
    head = f"{n(len(top))} {plural(len(top), 'статья', 'статьи', 'статей')} на первой странице поиска" if top else "Где наши статьи в выдаче"
    return section(T.eyebrow("positions", "Позиции"), T.title("positions", head), st + note + tbl + T.note("positions"))


def sec_geo(geo: dict, tiles: list, T: Texts) -> str:
    rows = list(geo["rows"])
    cited = [r for r in rows if r.get("cited") or r.get("cited_site")]
    asked = geo.get("asked") or len(rows)
    ya_ai = sum(1 for r in rows if str(r.get("engine", "")).startswith("Алиса"))
    ya_c = sum(1 for r in cited if str(r.get("engine", "")).startswith("Алиса"))
    if cited:
        tiles.append((n(len(cited)), plural(len(cited), "нейроответ ссылается", "нейроответа ссылаются", "нейроответов ссылаются") + " на нас",
                      f"Алиса — {n(ya_c)}, Google — {n(len(cited) - ya_c)}", False))
    st = (f'<div class="quad"><div class="mini"><b>{n(asked)}</b><span>запросов проверили</span></div>'
          f'<div class="mini"><b>{n(len(rows))}</b><span>раз нейросеть ответила сама (Алиса {n(ya_ai)}, Google {n(len(rows) - ya_ai)})</span></div>'
          f'<div class="mini ya"><b>{n(ya_c)}</b><span>ответов Алисы со ссылкой на нас</span></div>'
          f'<div class="mini g"><b>{n(len(cited) - ya_c)}</b><span>ответов Google со ссылкой на нас</span></div></div>')
    items = []
    for r in cited[:12]:
        txt = (r.get("ai_text") or "").replace("Содержимое ответа", "").strip()
        quote = (txt[:260].rsplit(" ", 1)[0] + "…") if len(txt) > 260 else txt
        ya = str(r.get("engine", "")).startswith("Алиса")
        items.append(f'<div class="ai"><div class="aih"><b>«{e(r["query"])}»</b><span class="tag {"ya-t" if ya else "g-t"}">{e(r.get("engine", ""))}</span></div>'
                     + (f'<p class="aiq">{e(quote)}</p>' if quote and not quote.startswith("Чат в режиме") else "")
                     + (f'<p class="sub">ссылка ведёт на статью: {e(r["url"].replace("https://", ""))}</p>' if r.get("cited") and r.get("url") else
                        '<p class="sub">ссылка ведёт на сайт</p>') + "</div>")
    body = st + ('<p class="note">Нейроответ — ответ Алисы над выдачей Яндекса или ответ Google в режиме ИИ (вкладка «Режим ИИ» в поиске Google); '
                 'ссылка в нём — бесплатный показ компании человеку, который ещё не выбрал, к кому обратиться. '
                 'Режим ИИ Google из России не открывается — посмотреть его можно через зарубежный адрес: google.com, вкладка «Режим ИИ». '
                 f'Ответы нейросетей меняются от раза к разу и от человека к человеку; замер {e(geo.get("checked", ""))}.</p>') + "".join(items) + T.note("geo")
    head = (f"Нейросети ссылаются на нас в {n(len(cited))} {plural(len(cited), 'ответе', 'ответах', 'ответах')}" if cited
            else "Нейросети пока не ссылаются на нас")
    return section(T.eyebrow("geo", "Нейроответы"), T.title("geo", head), body, slide=True)


def sec_leads(la: dict, tiles: list, T: Texts) -> str:
    goals = la.get("by_goal") or []
    leads = [g for g in goals if g.get("kind", "lead") == "lead"]
    micro = [g for g in goals if g.get("kind") == "micro"]
    total = la.get("count") or 0
    if total:
        tiles.append((n(total), plural(total, "заявка", "заявки", "заявок") + " из визитов со входом на статью", "Яндекс.Метрика", False))
    for g in micro[:1]:
        if g.get("entry"):
            tiles.append((n(g["entry"]), f'визитов со статьи: {g["label"]}', f'из {n(la.get("entry_visits"))} визитов, начавшихся со статьи', False))
    body = ""
    if la.get("entry_visits") is not None:
        body += f'<div class="kv"><span>Визиты, которые начались с наших статей (из поиска и других источников)</span><b>{n(la["entry_visits"])}</b></div>'
    if leads:
        body += ('<table><thead><tr><th>Заявки и обращения</th><th class="r">Вход со статьи</th><th class="r">Статья по ходу визита</th></tr></thead><tbody>'
                 + "".join(f'<tr><td>{e(g["label"])}</td><td class="r b">{n(g["entry"])}</td>'
                           f'<td class="r">{n(g.get("side")) if g.get("side") is not None else "—"}</td></tr>' for g in leads)
                 + "</tbody></table>")
    if micro:
        body += ('<table><thead><tr><th>Шаги к покупке</th><th class="r">Визитов со входом на статью</th></tr></thead><tbody>'
                 + "".join(f'<tr><td>{e(g["label"])}</td><td class="r b">{n(g["entry"])}</td></tr>' for g in micro) + "</tbody></table>")
    if la.get("by_article"):
        body += ('<h3 class="h3s">По статьям</h3><table><thead><tr><th>Статья</th><th>Что сделал человек</th><th class="r">Раз</th></tr></thead><tbody>'
                 + "".join(f'<tr><td>{e(x["title"])}</td><td>{e(x["kind"])}</td><td class="r b">{n(x["count"])}</td></tr>' for x in la["by_article"][:15])
                 + "</tbody></table>")
    body += ('<p class="note">Считаем визиты, которые начались со статьи блога: заявку, звонок или покупку засчитываем, где бы на сайте '
             'человек их ни сделал. Отдельная колонка — визиты, где статью прочитали по ходу, а вошли с другой страницы. Источник — Яндекс.Метрика. '
             'Блог работает на поиск: человек читает статью сейчас, а обращается часто позже, с главной или по телефону.</p>')
    side = la.get("side") or 0
    return section(T.eyebrow("leads", "Заявки"), T.title("leads", f"Заявки из визитов со входом на статью: {n(total)}"
                   + (f" · ещё {n(side)} — статью прочитали по ходу визита" if side else "")),
                   f'<div class="card">{body}</div>' + T.note("leads"))


READY = ' <span class="tag">статья готова</span>'


def sec_semantics(sm: dict, T: Texts) -> str:
    cov, rem, svc = sm["covered"], sm["remaining"], sm.get("service")
    nxt = [x for x in sm.get("next_month") or [] if not x.get("offtopic") and not x.get("duplicate_of")]
    per = sm.get("per_month") or 100
    shown = nxt[:per]
    fsum = sum(x["freq"] or 0 for x in shown)
    rem_f = rem.get("freq") if rem.get("freq") is not None else sum(x["freq"] or 0 for x in nxt)
    st = (f'<div class="quad"><div class="mini"><b>{n(cov["topics"])}</b><span>тем закрыто статьями</span></div>'
          f'<div class="mini"><b>{n(cov["freq"])}</b><span>их частотность в месяц</span></div>'
          f'<div class="mini"><b>{n(rem.get("topics") or len(nxt))}</b><span>тем для статей осталось</span></div>'
          f'<div class="mini"><b>{n(rem_f)}</b><span>их частотность в месяц</span></div></div>')
    share = cov["freq"] / max(1, cov["freq"] + (rem_f or 0))
    txt = (f'<p class="note">Частотность — {e(sm.get("freq_label", ""))}; широкое соответствие — это верхняя оценка спроса, а не обещание трафика. '
           f'Статьи уже закрывают {share * 100:.0f} % частотности тем, собранных для блога на сегодня. '
           + (f'Отдельно {n(svc["topics"])} {plural(svc["topics"], "тема", "темы", "тем")} с частотностью {n(svc["freq"])} '
              'поисковик отдаёт страницам услуг и каталогам, а не статьям: под них нужны коммерческие страницы, не блог.' if svc and svc.get("topics") else "") + "</p>")
    half = (len(shown) + 1) // 2

    def col(items):
        return ('<table class="small"><thead><tr><th>Тема</th><th class="r">Частота</th></tr></thead><tbody>'
                + "".join(f'<tr><td>{e(x.get("topic") or x["query"])}{READY if x.get("ready") else ""}<span class="qq">'
                          f'{e(((x.get("section") or "")[:1].upper() + (x.get("section") or "")[1:]) + (" · запрос: " + x["query"] if x.get("topic") and x.get("query") else ""))}</span></td>'
                          f'<td class="r">{n(x["freq"])}</td></tr>' for x in items) + "</tbody></table>")
    tbl = f'<h3 class="h3s">Темы следующего месяца</h3><div class="two">{col(shown[:half])}{col(shown[half:])}</div>' if shown else ""
    lack = (f'<p class="note b">На следующий месяц в собранной семантике {n(len(shown))} {plural(len(shown), "тема", "темы", "тем")} из ≈{n(per)} нужных '
            f'при текущем темпе, вместе — {n(fsum)} в месяц. Остальные темы соберём до начала месяца (смежные темы и вопросы клиентов).</p>'
            if len(shown) < per else f'<p class="note b">{n(len(shown))} тем на месяц закрывают {n(fsum)} частотности.</p>')
    return section(T.eyebrow("semantics", "Семантика"), T.title("semantics", "Что уже закрыто и что осталось"),
                   st + txt + lack + tbl + T.note("semantics"))


def sec_engagement(en: dict, tiles: list, T: Texts, upto: date = None) -> str:
    ms = [dict(m) for m in en.get("months") or [] if m.get("site")]
    if not ms:
        return ""
    for m in ms:
        m["label"] = month_label(m, upto)
    rows = "".join(
        '<tr' + (' class="mut"' if m.get("before") else "") + f'><td>{e(m["label"])}</td>'
        f'<td class="r">{secs((m.get("site") or {}).get("duration"))}</td>'
        f'<td class="r b">{secs((m.get("organic") or {}).get("duration"))}</td>'
        f'<td class="r">{n((m.get("organic") or {}).get("depth"))}</td>'
        f'<td class="r">{n((m.get("articles") or {}).get("visits")) if m.get("articles") else "—"}</td>'
        f'<td class="r b">{secs((m.get("articles") or {}).get("duration")) if m.get("articles") else "—"}</td></tr>' for m in ms)
    tbl = ('<table><thead><tr><th>Месяц</th><th class="r">Весь сайт: время</th><th class="r">Из поиска: время</th>'
           '<th class="r">Из поиска: страниц</th><th class="r">Читатели статей</th><th class="r">Их время</th></tr></thead>'
           f'<tbody>{rows}</tbody></table>')
    last, prevm = ms[-1], (ms[-2] if len(ms) > 1 else None)
    bits = []
    lo, po = (last.get("organic") or {}).get("duration"), ((prevm or {}).get("organic") or {}).get("duration")
    befores = [((m.get("organic") or {}).get("duration"), (m.get("organic") or {}).get("visits") or 0)
               for m in ms if m.get("before") and (m.get("organic") or {}).get("duration")]
    if lo and po:
        g = growth(lo, po)
        bits.append(f'Люди из поиска в {e(MONTH_PREP.get(last["label"].split(" (")[0], last["label"]))} проводят на сайте в среднем {secs(lo)}, '
                    f'в {e(MONTH_PREP.get(prevm["label"].split(" (")[0], prevm["label"]))} — {secs(po)}' + (f' ({g})' if g else "") + ".")
        if lo > po and g:
            tiles.append((g, "время на сайте у людей из поиска", f'{secs(po)} → {secs(lo)}', False))
    if befores and lo:
        avg_b = sum(d * v for d, v in befores) / max(1, sum(v for _, v in befores))   # взвешенно по визитам
        gb = growth(lo, avg_b)
        bits.append(f'За {len(befores)} {plural(len(befores), "месяц", "месяца", "месяцев")} до статей — в среднем {secs(avg_b)}'
                    + (f', сейчас {gb}' if gb else "") + ".")
    la = last.get("articles") or {}
    bd = en.get("beyond") or {}
    ov = (last.get("organic") or {}).get("visits") or 0
    if la.get("visits") and ov and la["visits"] / ov < 0.1:
        bits.append(f'Статьи дают пока {la["visits"] / ov * 100:.0f} % визитов из поиска на сайт'
                    + ' — на среднее время всего сайта они ещё не влияют, его определяют '
                    + ('каталог и карточки товаров.' if "магазин" in (en.get("niche") or "") else 'остальные страницы сайта.'))
    if la.get("visits"):
        bits.append(f'Читатели наших статей — {n(la["visits"])} {plural(la["visits"], "визит", "визита", "визитов")} из поиска '
                    f'за месяц — проводят на сайте {secs(la.get("duration"))}: это время чтения одной статьи.'
                    + (f' {n(bd["share"])} % из них идут дальше блога — на услуги, цены и другие страницы сайта ({n(bd["went_on"])} '
                       f'{plural(bd["went_on"], "визит", "визита", "визитов")}).' if bd.get("share") is not None else ""))
    body = (f'<p class="note b">{" ".join(bits)}</p>' if bits else "") + tbl \
        + '<p class="note">Серым — месяцы до первых статей.' + (f' {e(en["note"][:1].upper() + en["note"][1:])}.' if en.get("note") else "") + '</p>'
    return section(T.eyebrow("engagement", "Время на сайте"), T.title("engagement", "Сколько люди проводят на сайте"), body + T.note("engagement"))


def sec_offer(of: dict, sm: dict, contract, end: date, T: Texts) -> str:
    """Предложение на следующий месяц (report.offer): темп N в день → ≈M статей, какие темы и сколько спроса."""
    per_month, pdx = int(of.get("per_month") or 0), int(of.get("per_day") or 0)
    if not per_month and pdx:
        per_month = pdx * 30
    plan = [x for x in sm.get("next_month") or [] if not x.get("offtopic") and not x.get("duplicate_of")][:per_month]
    if not plan or not pdx:
        return ""
    base = int(contract or of.get("base") or per_month)
    f_all = sum(x["freq"] or 0 for x in plan)
    f_base = sum(x["freq"] or 0 for x in plan[:base])
    now = of.get("now_per_day") or pdx
    st = (f'<div class="quad"><div class="mini"><b>{n(now)}</b><span>статей в день выходит сейчас'
          + (f' (с {date.fromisoformat(of["since"]).strftime("%d.%m")}' + (f', было {n(of["was_per_day"])}' if of.get("was_per_day") else "") + ")"
             if of.get("since") else "")
          + f'</span></div><div class="mini"><b>{n(pdx)}</b><span>статей в день — предлагаем на следующий месяц</span></div>'
          f'<div class="mini"><b>≈{n(per_month)}</b><span>статей за месяц' + (f" вместо {n(base)}" if base != per_month else "") + '</span></div>'
          f'<div class="mini"><b>{n(f_all)}</b><span>частотность их главных запросов в месяц</span></div></div>')
    ratio = f"{f_all / max(1, f_base):.1f}".replace(".0", "").replace(".", ",")
    txt = (f'<p class="note b">' + (f'По договору — {n(base)} статей в месяц. ' if contract else "")
           + f'Сейчас выходит по {n(now)} статей в день, и каждая проходит те же проверки. Предлагаем {n(pdx)} в день на следующий месяц — '
           f'это ≈{n(per_month)} статей.'
           + (f' Первые {n(base)} тем плана закрывают {n(f_base)} запросов в месяц, все {n(len(plan))} — {n(f_all)}: '
              f'в {ratio} раза больше спроса, к которому сайт получает доступ.' if base < len(plan) and f_base else
              f' Темы плана закрывают {n(f_all)} запросов в месяц.')
           + ' Частотность — по широкому соответствию Вордстата: это верхняя оценка спроса, а не обещание трафика.</p>')
    groups: dict = {}
    for i, x in enumerate(plan):
        sec = (x.get("section") or "другое").strip() or "другое"
        g = groups.setdefault(sec[:1].upper() + sec[1:], {"n": 0, "f": 0, "top": [], "first": 0})
        g["n"] += 1
        g["f"] += x["freq"] or 0
        g["first"] += i < base
        g["top"].append(x)
    two = base != per_month
    rows = "".join(
        f'<tr><td><b>{e(k)}</b><span class="qq">{e(", ".join(y["query"] for y in sorted(g["top"], key=lambda y: -(y["freq"] or 0))[:3]))}</span></td>'
        + (f'<td class="r">{n(g["first"])}</td>' if two else "") + f'<td class="r b">{n(g["n"])}</td><td class="r">{n(g["f"])}</td></tr>'
        for k, g in sorted(groups.items(), key=lambda kv: -kv[1]["f"]))
    tbl = ('<table><thead><tr><th>Рубрика · самые частотные запросы</th>' + (f'<th class="r">Статей при {n(base)}</th>' if two else "")
           + f'<th class="r">При {n(per_month)}</th><th class="r">Частотность</th></tr></thead><tbody>' + rows + '</tbody></table>')
    nxt_start = end + timedelta(days=1)
    return section(T.eyebrow("offer", "Предложение"), T.title("offer", f"Следующий месяц: {n(pdx)} статей в день — ≈{n(per_month)} статей"),
                   st + txt + tbl + f'<p class="note">Период — с {nxt_start.strftime("%d.%m")}. Темы — из плана в том порядке, в каком они '
                   'пишутся; полный список с частотностью — в следующем разделе.</p>' + T.note("offer"))


def appendix_positions(pos: dict, titles: dict, T: Texts) -> str:
    rows = sorted(pos["rows"], key=lambda r: (min(r.get("pos") or 99, r.get("google") or 99), titles.get(r["url"].rstrip("/")) or r["query"]))
    body = ('<table class="pos small"><thead><tr><th>№</th><th>Статья · главный запрос</th><th class="r ya-t">Яндекс</th><th class="r g-t">Google</th>'
            "</tr></thead><tbody>"
            + "".join(f'<tr><td>{i}</td><td>{e(titles.get(r["url"].rstrip("/")) or r["query"])}<span class="qq">{e(r["query"])}</span></td>'
                      f'<td class="r b">{_pc(r.get("pos"), "yandex", r, False)}</td><td class="r b">{_pc(r.get("google"), "google", r, False)}</td></tr>'
                      for i, r in enumerate(rows, 1)) + "</tbody></table>")
    return section(T.eyebrow("appendix", "Приложение"), T.title("appendix", "Все статьи и их места в поиске"), body, slide=True)


MISSING_WORDS = {
    "traffic_monthly": "переходы из поиска по месяцам", "engagement": "время на сайте", "index": "индексация",
    "serp": "позиции статей и нейроответы", "leads_articles": "заявки со статей", "semantics": "семантика",
    "articles": "статьи за месяц",
}


_TECH = re.compile(r"[A-Z]{2,}_|\.env|\.ya?ml|\.py\b|KEYS|report\.|metrika\.|orchestrator|setup_|HTTP|Error|Exception|engine/")


def plain(msg: str) -> str:
    """Причина «почему не снято» — для владельца сайта: без имён ключей, файлов и команд
    (они нужны агенту и печатаются в консоли, а не в PDF)."""
    s = re.sub(r"\s*\([^()]*\)", lambda m: "" if _TECH.search(m.group(0)) else m.group(0), str(msg or ""))
    parts = s.split(" — ")
    parts = [p for i, p in enumerate(parts) if i == 0 or not _TECH.search(p)]
    out = " — ".join(parts).strip().rstrip(";,:")
    return out if out and not _TECH.search(out) else "источник не ответил"


def sec_missing(errors: dict, T: Texts) -> str:
    items = [(MISSING_WORDS.get(k, k), plain(v)) for k, v in (errors or {}).items() if v and not k.startswith("_")]
    if not items:
        return ""
    li = "".join(f'<li><b>{e(k.capitalize())}</b> — {e(v)}</li>' for k, v in items)
    return section(T.eyebrow("missing", "Чего нет в отчёте"), T.title("missing", "Эти цифры в этот раз не сняты"),
                   f'<ul class="miss">{li}</ul><p class="note">Нулей вместо недоступных данных в отчёте нет: раздел, который не удалось '
                   'посчитать, просто не показан. Как только доступ появится или сервис ответит — цифры будут в следующем отчёте.</p>')


def draft_plan(snap: dict, plan_ask: str = "", cmd: str = "./venv-python engine/seo-agent/orchestrator.py report") -> str:
    """Черновик «Что дальше» из цифр месяца. Владелец правит его — в отчёт идут только строки «- …»."""
    B = snap.get("blocks") or {}
    lines = ["# Что дальше — черновик из цифр месяца. Поправьте под себя: в отчёт идут только строки, которые",
             "# начинаются с «- ». Пустой файл (или без таких строк) — раздела «Что дальше» в отчёте не будет.",
             f"# После правки пересоберите: {cmd} --month " + str(snap.get("month") or "")[:7] + " --render-only", ""]
    art = B.get("articles") or {}
    if art.get("count"):
        start, upto = date.fromisoformat(snap["period"][0]), date.fromisoformat(snap["upto"])
        if art.get("by_day"):   # темп — с первой статьи периода: завод мог стартовать позже начала месяца
            start = max(start, date.fromisoformat(min(art["by_day"])))
        pace = art["count"] / max(1, (upto - start).days + 1)
        word = "статье" if round(pace) == 1 else "статьи" if 2 <= round(pace) <= 4 else "статей"
        lines.append(f"- Продолжаем публиковать по {max(1, round(pace))} {word} в день без пропусков.")
    rub = art.get("rubrics") or {}
    low = sorted(rub.items(), key=lambda kv: kv[1])[:2]
    if low and len(rub) > 3:
        lines.append(f"- Добавляем статьи в рубрики, где их пока меньше всего: {', '.join(k for k, _ in low)}.")
    pos = B.get("positions") or {}
    near = [r for r in pos.get("rows", []) if not (r.get("pos") and r["pos"] <= 10) and r.get("google") and r["google"] <= 10]
    if near:
        lines.append(f"- {len(near)} {plural(len(near), 'статья', 'статьи', 'статей')} уже на первой странице Google, но не в Яндексе — "
                     "усиливаем их перелинковкой и свежими данными.")
    geo = B.get("geo") or {}
    if geo.get("rows") and not any(r.get("cited") for r in geo["rows"]):
        lines.append("- Усиливаем статьи под ответы нейросетей: короткий ответ в начале, цифры и цены в таблицах.")
    lines.append("- " + (plan_ask or "От вас: фото с ваших объектов и короткие комментарии эксперта — с ними статьи заметнее "
                                     "и в поиске, и у клиентов."))
    return "\n".join(lines) + "\n"


def plan_items(text: str) -> list:
    return [ln.strip()[1:].strip(" •").strip() for ln in (text or "").splitlines()
            if ln.strip().startswith(("- ", "• ")) and ln.strip()[1:].strip()]


def _extra_sections(T: Texts, after: str) -> str:
    out = []
    for x in T.raw.get("extra") or []:
        if not isinstance(x, dict) or str(x.get("after") or "plan") != after:
            continue
        paras = "".join(f"<p>{e(p.strip())}</p>" for p in str(x.get("text") or "").split("\n\n") if p.strip())
        out.append(section(str(x.get("eyebrow") or ""), str(x.get("title") or ""), paras))
    return "".join(out)


def render_html(snap: dict, *, brand: str, domain: str, prefix: str, report: dict | None = None,
                texts: dict | None = None, titles: dict | None = None, plan: list | None = None,
                extra_css: str = "", template: str | None = None) -> str:
    """Снимок → HTML. report — блок report: из site.config.yml; texts — Тексты.yml участника."""
    rep = report or {}
    T = Texts(texts)
    B = snap.get("blocks") or {}
    titles = titles or {}
    hide = set(str(x) for x in rep.get("hide") or []) | set(str(x) for x in T.raw.get("hide") or [])
    start, end = (date.fromisoformat(x) for x in snap["period"])
    upto = date.fromisoformat(snap["upto"])
    period_lbl = f"{ru_date(start, start.year != upto.year)} — {ru_date(upto)}"
    tiles, parts = [], []

    def add(sec: str, html_text: str):
        if html_text and sec not in hide:
            parts.append(html_text)
            parts.append(_extra_sections(T, sec))

    contract = rep.get("contract_articles")
    try:
        contract = int(contract) if contract else None
    except (TypeError, ValueError):
        contract = None
    art = B.get("articles")
    pace = rep.get("pace_per_day") or snap.get("per_day")
    try:
        pace = int(round(float(pace))) if pace else 0
    except (TypeError, ValueError):
        pace = 0
    left = max(0, (contract or 0) - (art or {}).get("count", 0))
    done_by = upto + timedelta(days=-(-left // pace)) if left and pace else None
    if art and contract and upto < end:
        if not left:
            sub = "план месяца выполнен"
        elif done_by and done_by <= end:
            sub = f'оставшиеся {n(left)} выходят по {pace} в день — к {done_by.strftime("%d.%m")} будет {n(contract)}'
        elif done_by:
            sub = f'оставшиеся {n(left)} выходят по {pace} в день — {n(contract)}-я статья выйдет {done_by.strftime("%d.%m")}'
        else:
            sub = f"осталось {n(left)}"
        tiles.append((f'{n(art["count"])} из {n(contract)}', "статей за месяц по договору", sub, True))
    elif art and contract:
        tiles.append((f'{n(art["count"])} из {n(contract)}', "статей за месяц по договору",
                      "план месяца выполнен" if art["count"] >= contract else f'вышло {n(art["count"])}', True))
    if art and "work" not in hide:
        if not contract:
            days = max(1, (upto - max(start, date.fromisoformat(min(art["by_day"])) if art.get("by_day") else start)).days + 1)
            tiles.append((n(art["count"]), plural(art["count"], "статья опубликована", "статьи опубликовано", "статей опубликовано"),
                          f"в среднем {n(round(art['count'] / days, 1))} в день", True))
        rows = [(f"Новые статьи в блоге {domain}" + ("/" + prefix if prefix else ""), "шт.", art["count"])]
        if art.get("rubrics"):
            rows.append(("Рубрики блога, где вышли статьи", "шт.", len(art["rubrics"])))
        if art.get("total"):
            rows.append(("Всего наших статей на конец периода", "шт.", art["total"]))
        tbl = ('<table class="works"><thead><tr><th>№</th><th>Позиция</th><th>Ед.</th><th class="r">Кол-во</th></tr></thead><tbody>'
               + "".join(f'<tr><td>{i}</td><td>{e(lb)}</td><td>{e(u)}</td><td class="r b">{n(v)}</td></tr>'
                         for i, (lb, u, v) in enumerate(rows, 1)) + "</tbody></table>")
        side = ""
        if art.get("rubrics"):
            mx = max(art["rubrics"].values())
            side = ('<div class="card"><h3>О чём статьи</h3><p class="sub">Статей в каждой рубрике за месяц</p>'
                    + "".join(f'<div class="hbar"><span>{e(k)}</span><i style="width:{v / mx * 100:.0f}%"></i><b>{n(v)}</b></div>'
                              for k, v in sorted(art["rubrics"].items(), key=lambda kv: -kv[1])[:8]) + "</div>")
        daily = ""
        if art.get("by_day"):
            pts = [(datetime.fromisoformat(k).strftime("%d.%m"), v) for k, v in sorted(art["by_day"].items())]
            daily = f'<div class="card"><h3>Статьи по дням</h3><p class="sub">Сколько вышло каждый день</p>{bars_svg(pts)}</div>'
        contract_note = ""
        if contract and upto < end and left and done_by:
            contract_note = (f'<p class="note b">По договору — {n(contract)} статей за месяц ({start.strftime("%d.%m")}–{end.strftime("%d.%m")}). '
                             f'На {upto.strftime("%d.%m")} вышло {n(art["count"])}; оставшиеся {n(left)} выходят по {pace} в день — '
                             + (f'к концу периода будет {n(contract)}.' if done_by <= end else f'{n(contract)}-я статья выйдет {done_by.strftime("%d.%m")}.')
                             + '</p>')
        add("work", section(T.eyebrow("work", "Работа за месяц"), T.title("work", "Что сделали"),
                            f'<p class="cap">Выполненные работы · {start.strftime("%d.%m")}–{upto.strftime("%d.%m.%Y")}</p>{contract_note}{tbl}'
                            + (f'<div class="two">{daily}{side}</div>' if daily or side else "") + T.note("work")))
    if B.get("traffic_monthly") and "traffic" not in hide:
        add("traffic", sec_traffic_monthly(B["traffic_monthly"], tiles, T, upto))
    if B.get("engagement") and "engagement" not in hide:
        add("engagement", sec_engagement(B["engagement"], tiles, T, upto))
    if B.get("index") and "index" not in hide:
        add("index", sec_index(B["index"], tiles, T))
    pos = B.get("positions")
    if pos and pos.get("rows") and "positions" not in hide:
        add("positions", sec_positions(pos, titles, tiles, T))
    geo = B.get("geo")
    if geo and geo.get("rows") and "geo" not in hide:
        add("geo", sec_geo(geo, tiles, T))
    if B.get("leads_articles") and "leads" not in hide:
        add("leads", sec_leads(B["leads_articles"], tiles, T))
    if B.get("semantics"):
        if rep.get("offer") and "offer" not in hide:
            add("offer", sec_offer(rep["offer"], B["semantics"], contract, end, T))
        if "semantics" not in hide:
            add("semantics", sec_semantics(B["semantics"], T))
    if plan and "plan" not in hide:
        add("plan", section(T.eyebrow("plan", "Следующий месяц"), T.title("plan", "Что дальше"),
                            '<ul class="plan">' + "".join(f"<li>{e(x)}</li>" for x in plan) + "</ul>" + T.note("plan")))
    if pos and pos.get("rows") and "appendix" not in hide:
        add("appendix", appendix_positions(pos, titles, T))
    if "missing" not in hide:
        add("missing", sec_missing(snap.get("errors") or {}, T))
    tiles = tiles[:6]
    th = "".join(f'<div class="tile{" hi" if hi else ""}"><b>{e(v)}</b><span class="t">{e(t)}</span><span class="s">{e(s)}</span></div>'
                 for v, t, s, hi in tiles)
    mno = int(snap.get("month_no") or 1)
    ordinal = ORD[mno - 1] if mno <= len(ORD) else f"{mno}-й"
    lead_bits = []
    if art:
        lead_bits.append(f"на {e(domain)}{('/' + e(prefix)) if prefix else ''} вышло {n(art['count'])} {plural(art['count'], 'статья', 'статьи', 'статей')}")
    if pos and pos.get("rows"):
        y10, _, _ = pos_counts(pos["rows"], "pos")
        g10, _, _ = pos_counts(pos["rows"], "google")
        lead_bits.append(f"в топ-10 по главному запросу статьи — {n(y10)} в Яндексе и {n(g10)} в Google")
    lead = (f"С {ru_date(start, False)} " + ", ".join(lead_bits) + ".") if lead_bits else ""
    srcs = ", ".join(sorted({b.get("source") for b in B.values() if isinstance(b, dict) and b.get("source")}))
    author = T.get("author", str(rep.get("author") or ""))
    fields = dict(
        title=e(T.get("title", f"Отчёт {brand} — {ru_date(start, False)} — {ru_date(upto)}")),
        brand=e(T.get("brand", brand)), scope=e(T.get("scope", "блог")), period=e(period_lbl),
        author=(" · " + e(author)) if author else "",
        eyebrow=e(T.get("eyebrow", f"Отчёт за {ordinal} месяц")),
        h1=e(T.get("h1", "Блог работает: что изменилось за месяц")),
        lead=e(T.get("lead")) if T.get("lead") else lead, tiles=th, body="".join(parts),
        sources=e(srcs or "данные сайта"), taken=e(snap.get("taken") or snap["upto"]),
        foot=e(T.get("foot", "Чего нет в источниках, в отчёт не попало.")),
        css=CSS, extra_css=extra_css or "")
    tpl = template or TEMPLATE
    try:
        return tpl.format(**fields)
    except (KeyError, IndexError, ValueError):
        # своя обёртка с ошибкой в {полях} — отчёт всё равно собирается стандартной
        return TEMPLATE.format(**fields)


CSS = """
:root{--paper:#fff;--paper-2:#f7f6f2;--ink:#242424;--ink-2:#4d4c48;--muted:#6b6a65;--line:#e6e4dd;--accent:#ffcd00;
--accent-soft:#fff3bf;--bar:#f5c400;--bar-before:#d9d7cf;--up:#1b7a3a;--dn:#b3261e;--ya:#fc3f1d;--g:#3b78e7}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:400 15px/1.55 Manrope,system-ui,-apple-system,"Segoe UI",sans-serif}
.wrap{max-width:820px;margin:0 auto;padding:40px 32px 56px}
.top{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;font-size:13px;color:var(--ink-2);padding-bottom:18px;border-bottom:1px solid var(--line)}
.brand{font:700 15px/1.2 Montserrat,system-ui,sans-serif;color:var(--ink);display:flex;gap:8px;align-items:center}
.brand i{width:12px;height:12px;border-radius:3px;background:var(--accent);display:inline-block}
.eyebrow{font:700 11px/1.4 Montserrat,system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);margin:34px 0 8px}
h1{font:800 38px/1.12 Montserrat,system-ui,sans-serif;letter-spacing:-.02em;margin:0 0 14px}
h2{font:800 26px/1.2 Montserrat,system-ui,sans-serif;letter-spacing:-.01em;margin:0 0 14px;break-after:avoid}
h3{font:700 16px/1.3 Montserrat,system-ui,sans-serif;margin:0 0 4px}
.lead{font-size:17px;color:var(--ink-2);margin:0 0 22px}
.tiles{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.tile{background:var(--paper-2);border-radius:14px;padding:16px 18px;display:flex;flex-direction:column;gap:2px;break-inside:avoid}
.tile.hi{background:var(--accent)}.tile b{font:800 30px/1.1 Montserrat,system-ui,sans-serif}.tile .t{font:700 14px/1.3 Montserrat,system-ui,sans-serif}
.tile .s{font-size:13px;color:var(--ink-2)}
.sec{margin-top:38px}.keep{break-inside:avoid;break-after:avoid}.keep .eyebrow{margin-top:0}
.cap{font:700 12px/1.4 Montserrat,system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
table{width:100%;border-collapse:collapse;margin:8px 0 14px}thead{display:table-header-group}tr{break-inside:avoid}
th{font:700 11px/1.4 Montserrat,system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);text-align:left;padding:8px 8px 8px 0;border-bottom:2px solid var(--ink)}
td{padding:9px 8px 9px 0;border-bottom:1px solid var(--line);vertical-align:top}.r{text-align:right}.b{font-weight:700}
.works td:first-child{color:var(--muted);width:28px}
.two{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;margin-top:10px}
.card{border:1px solid var(--line);border-radius:14px;padding:16px 18px;break-inside:avoid}.sub{font-size:13px;color:var(--muted);margin:0 0 10px}
.hbar{display:grid;grid-template-columns:1fr 34% 34px;gap:8px;align-items:center;font-size:13px;margin:5px 0}
.hbar i{display:block;height:10px;border-radius:3px;background:var(--bar)}.hbar b{text-align:right}
.kv{display:flex;justify-content:space-between;gap:10px;border-top:1px solid var(--line);padding:7px 0;font-size:14px}
.chart{width:100%;height:auto;display:block;margin:4px 0 8px}.chart .ax{font:500 10px Manrope,system-ui,sans-serif;fill:var(--muted)}
.chart .vl{font:700 11px Montserrat,system-ui,sans-serif;fill:var(--ink)}
.note{font-size:13px;color:var(--muted)}.up{color:var(--up);font-weight:700;font-size:13px}.dn{color:var(--dn);font-weight:700;font-size:13px}
ul.plan,ul.miss{padding:0;list-style:none;margin:8px 0}ul.plan li,ul.miss li{display:flex;gap:10px;border-bottom:1px solid var(--line);padding:8px 0;break-inside:avoid}
ul.plan li:before{content:"→";color:var(--bar);font-weight:700}ul.miss li{display:block;font-size:14px}
.tag{font-size:12px;color:var(--muted);white-space:nowrap}
.ya-t{color:var(--ya)}.g-t{color:var(--g)}
.legend{font-size:13px;color:var(--ink-2);margin:0 0 4px;display:flex;gap:14px;align-items:center}
.legend i{display:inline-block;width:12px;height:12px;border-radius:3px;margin-right:-8px}.legend i.ya{background:var(--ya)}.legend i.g{background:var(--g)}
.quad{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:6px 0 12px}
.mini{background:var(--paper-2);border-radius:12px;padding:12px 14px;display:flex;flex-direction:column;gap:2px;break-inside:avoid;border-top:4px solid var(--line)}
.mini b{font:800 26px/1.1 Montserrat,system-ui,sans-serif}.mini span{font-size:12.5px;color:var(--ink-2)}
.mini.ya{border-top-color:var(--ya)}tr.mut td{color:var(--muted)}td.r{white-space:nowrap}.mini.g{border-top-color:var(--g)}
.big{font:800 34px/1.1 Montserrat,system-ui,sans-serif;margin:6px 0 2px}.big small{font:600 15px Manrope,system-ui,sans-serif;color:var(--muted)}
.qq{display:block;font-size:12px;color:var(--muted)}table.small td{padding:6px 8px 6px 0;font-size:13px}
.ai{border:1px solid var(--line);border-radius:12px;padding:12px 14px;margin:10px 0;break-inside:avoid}
.aih{display:flex;justify-content:space-between;gap:10px}.aiq{font-size:13.5px;color:var(--ink-2);border-left:3px solid var(--line);padding-left:10px;margin:8px 0}
.h3s{margin-top:18px}.slide{break-before:page}
.foot{margin-top:40px;padding-top:14px;border-top:1px solid var(--line);font-size:12px;color:var(--muted)}
@media (max-width:640px){.wrap{padding:24px 16px 40px}h1{font-size:28px}.two,.tiles{grid-template-columns:1fr}.quad{grid-template-columns:repeat(2,minmax(0,1fr))}
th,td{overflow-wrap:anywhere}}
@page{size:A4;margin:14mm 12mm}@media print{.wrap{padding:0;max-width:none}.sec{break-inside:auto}}
"""

TEMPLATE = """<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>{title}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@600;700;800&family=Manrope:wght@400;500;700&display=swap" rel="stylesheet">
<style>{css}</style><style>{extra_css}</style></head><body><div class="wrap">
<div class="top"><span class="brand"><i></i>{brand} · {scope}</span><span>{period}{author}</span></div>
<div class="eyebrow">{eyebrow}</div><h1>{h1}</h1><p class="lead">{lead}</p><div class="tiles">{tiles}</div>
{body}
<div class="foot">Цифры за {period}: {sources}. Данные сняты {taken}. {foot}</div>
</div></body></html>"""
