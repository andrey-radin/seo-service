import { describe, expect, it } from "vitest";
import { extractExtraFacts } from "./extra-audit";

const HTML = `<!doctype html>
<html lang="ru">
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="stylesheet" href="/app.css">
  <link rel="stylesheet" href="/print.css">
  <script src="/blocking.js"></script>
  <script src="/defer.js" defer></script>
  <script src="/module.js" type="module"></script>
</head>
<body>
  <a href="#main">К содержимому</a>
  <nav><a href="/">Главная</a></nav>
  <main>
    <h1>Заголовок</h1>
    <h3>Пропуск уровня</h3>
    <img src="/a.jpg">
    <img src="/b.jpg" alt="" width="10" height="10">
    <img src="/c.jpg" alt="котёл" width="20" height="20">
    <a href="/x"><img src="/x.png" alt="иконка"></a>
    <a href="/empty"></a>
    <a href="/aria" aria-label="Профиль"></a>
    <button></button>
    <button aria-label="Закрыть"></button>
    <button><span>Отправить</span></button>
    <form>
      <label for="q">Поиск</label>
      <input id="q" name="q" type="text">
      <input name="unlabeled" type="email">
      <input type="hidden" name="token">
      <input type="submit" value="Ок">
      <textarea name="comment"></textarea>
      <label>Согласие <input type="checkbox" name="agree"></label>
      <select name="city"><option>Москва</option></select>
    </form>
    <iframe src="/frame" title="Карта"></iframe>
    <iframe src="/ad"></iframe>
    <iframe src="/hidden" aria-hidden="true"></iframe>
    <table><caption>Продажи</caption><tr><td>1</td></tr></table>
    <table><tr><td>без заголовков</td></tr></table>
    <video><track kind="captions" src="/ru.vtt"></video>
    <video src="/silent.mp4"></video>
    <div id="dup"></div>
    <div id="dup"></div>
    <div id="unique"></div>
    <span tabindex="2">Первый</span>
    <span tabindex="-1">Минус</span>
  </main>
</body>
</html>`;

describe("extractExtraFacts (F-T2-16)", () => {
  const facts = extractExtraFacts(HTML);

  it("видит alt только как отсутствие атрибута, а не пустую строку", () => {
    expect(facts.images).toHaveLength(4);
    expect(facts.images[0]!.alt).toBeNull();
    expect(facts.images[1]!.alt).toBe("");
    expect(facts.images[2]!.alt).toBe("котёл");
  });

  it("считает изображения без width/height", () => {
    expect(facts.imagesWithoutDimensions).toBe(2);
  });

  it("находит поля без программной метки и не считает скрытые", () => {
    const controls = facts.formControls.map((control) => control.name);
    expect(controls.sort()).toEqual(["agree", "city", "comment", "q", "unlabeled"]);
    const unlabeled = facts.formControls.filter((control) => !control.hidden && !control.labeled);
    expect(unlabeled.map((control) => control.name).sort()).toEqual(["city", "comment", "unlabeled"]);
  });

  it("находит кнопки, ссылки и iframe без доступного имени", () => {
    expect(facts.buttons).toHaveLength(3);
    expect(facts.buttons.filter((button) => button.text.length === 0 && button.ariaName === null)).toHaveLength(1);
    expect(facts.linksWithoutName).toBe(1);
    expect(facts.iframes).toHaveLength(3);
    expect(facts.iframes.filter((iframe) => iframe.title === null && !iframe.ariaHidden)).toHaveLength(1);
  });

  it("видит структуру: заголовки, ориентиры, таблицы, медиа", () => {
    expect(facts.headingLevels).toEqual([1, 3]);
    expect(facts.hasMain).toBe(true);
    expect(facts.hasNav).toBe(true);
    expect(facts.hasSkipLink).toBe(true);
    expect(facts.tables).toHaveLength(2);
    expect(facts.tables[0]).toEqual({ headers: 0, hasCaption: true });
    expect(facts.tables[1]).toEqual({ headers: 0, hasCaption: false });
    expect(facts.media).toEqual([
      { tag: "video", captions: true },
      { tag: "video", captions: false },
    ]);
  });

  it("находит дубли id и положительный tabindex", () => {
    expect(facts.duplicateIds).toEqual(["dup"]);
    expect(facts.positiveTabindex).toBe(1);
  });

  it("считает блокирующие ресурсы и запрет масштабирования", () => {
    expect(facts.renderBlockingScripts).toBe(1);
    expect(facts.stylesheets).toBe(2);
    expect(facts.zoomDisabled).toBe(false);
  });

  it("видит запрет масштабирования в viewport", () => {
    const zoom = extractExtraFacts(
      `<html lang="ru"><head><meta name="viewport" content="width=device-width, maximum-scale=1.0"></head></html>`,
    );
    expect(zoom.zoomDisabled).toBe(true);
    const scalable = extractExtraFacts(
      `<html lang="ru"><head><meta name="viewport" content="width=device-width, maximum-scale=2"></head></html>`,
    );
    expect(scalable.zoomDisabled).toBe(false);
  });

  it("не путает языковой код с отсутствием html", () => {
    expect(facts.lang).toBe("ru");
    expect(extractExtraFacts("<html><body></body></html>").lang).toBeNull();
  });
});
