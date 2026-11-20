import { describe, expect, it } from "vitest";
import {
  decodeHtmlEntities,
  htmlToText,
  sanitizeHtml,
  textToHtml,
} from "./sanitize";

/** F-T2-13 (§15): whitelist-санитайзер — XSS, Word-мусор, устойчивость к мусору. */

function counts(list: { name: string; count: number }[]): Record<string, number> {
  return Object.fromEntries(list.map((entry) => [entry.name, entry.count]));
}

describe("sanitizeHtml — XSS", () => {
  it("удаляет исполняемые блоки вместе с содержимым", () => {
    const result = sanitizeHtml(
      '<p>до</p><script>alert(1)</script><style>p{color:red}</style>' +
        '<iframe src="https://evil.test"></iframe><p>после</p>',
    );

    expect(result.html).toBe("<p>до</p><p>после</p>");
    expect(result.text).toBe("до после");
    expect(counts(result.removedTags)).toMatchObject({ script: 1, style: 1, iframe: 1 });
    expect(result.notes).toContain("опасные блоки удалены вместе с содержимым: 3");
  });

  it("снимает обработчики событий и style", () => {
    const result = sanitizeHtml('<p onclick="steal()" style="x" class="MsoNormal">текст</p>');

    expect(result.html).toBe("<p>текст</p>");
    expect(counts(result.removedAttributes)).toEqual({ onclick: 1, style: 1, class: 1 });
  });

  it("блокирует javascript: и data: в href/src", () => {
    const result = sanitizeHtml(
      '<a href="javascript:alert(1)">x</a><img src="data:text/html;base64,PHN2Zz4=" alt="a">',
    );

    expect(result.html).toBe('<a>x</a><img alt="a">');
    expect(result.blockedUrls).toEqual([
      "javascript:alert(1)",
      "data:text/html;base64,PHN2Zz4=",
    ]);
    expect(counts(result.removedAttributes)).toMatchObject({ href: 1, src: 1 });
  });

  it("раскрывает сущности перед проверкой схемы", () => {
    const result = sanitizeHtml('<a href="&#106;avascript&#58;alert(1)">x</a>');
    expect(result.html).toBe("<a>x</a>");
    expect(result.blockedUrls).toEqual(["&#106;avascript&#58;alert(1)"]);
  });

  it("не обходится управляющими символами внутри схемы", () => {
    const result = sanitizeHtml('<a href="java\tscript:alert(1)">x</a>');
    expect(result.html).toBe("<a>x</a>");
  });

  it("сохраняет безопасные ссылки и добавляет rel при target=_blank", () => {
    const result = sanitizeHtml(
      '<a href="https://site.test/a?x=1&amp;y=2" target="_blank" rel="noopener">a</a>',
    );
    expect(result.html).toBe(
      '<a href="https://site.test/a?x=1&amp;y=2" target="_blank" rel="noopener">a</a>',
    );
    expect(result.removedAttributes).toEqual([]);
  });

  it("отбрасывает неизвестный target и нечисловые размеры", () => {
    const result = sanitizeHtml('<a href="/x" target="evil">x</a><img src="/i.png" width="100%">');
    expect(result.html).toBe('<a href="/x">x</a><img src="/i.png">');
    expect(counts(result.removedAttributes)).toEqual({ target: 1, width: 1 });
  });
});

describe("sanitizeHtml — Word и грязная разметка", () => {
  it("переваривает фрагмент из Word: комментарии, o:p, mso-стили", () => {
    const word =
      "<!--StartFragment--><p class=MsoNormal><b>Жирный</b> текст<o:p></o:p></p>" +
      '<span style=\'mso-bidi-font-family:"Times New Roman"\'>ещё</span><!--EndFragment-->';

    const result = sanitizeHtml(word);
    expect(result.html).toBe("<p><b>Жирный</b> текст</p><span>ещё</span>");
    expect(counts(result.removedTags)).toMatchObject({ "o:p": 2 });
  });

  it("разворачивает неизвестные теги, сохраняя содержимое", () => {
    const result = sanitizeHtml("<custom-tag><p>внутри</p></custom-tag>");
    expect(result.html).toBe("<p>внутри</p>");
    expect(counts(result.removedTags)).toEqual({ "custom-tag": 2 });
  });

  it("закрывает незакрытые теги и выкидывает лишние закрывающие", () => {
    expect(sanitizeHtml("<b>жирный").html).toBe("<b>жирный</b>");
    expect(sanitizeHtml("</div>текст").html).toBe("текст");
  });

  it("не принимает `<` в тексте за тег", () => {
    // `<` перед пробелом — текст; `<b` без `>` в конце — тоже текст, а не тег.
    expect(sanitizeHtml("5 < 6 и a<b").html).toBe("5 &lt; 6 и a&lt;b");
    expect(sanitizeHtml("a <b>b</b>").html).toBe("a <b>b</b>");
  });

  it("выравнивает таблицу: неявные закрытия td/tr", () => {
    const result = sanitizeHtml("<table><tr><td>1<td>2<tr><td>3</table>");
    expect(result.html).toBe(
      "<table><tr><td>1</td><td>2</td></tr><tr><td>3</td></tr></table>",
    );
  });

  it("идемпотентен: повторная очистка ничего не меняет", () => {
    const first = sanitizeHtml(
      '<p onclick="x">a<script>b</script></p><a href="javascript:1">c</a>',
    );
    const second = sanitizeHtml(first.html);
    expect(second.html).toBe(first.html);
    expect(second.changed).toBe(false);
    expect(second.removedTags).toEqual([]);
    expect(second.removedAttributes).toEqual([]);
  });

  it("чистый фрагмент не считается изменённым", () => {
    const clean = '<p>Привет, <strong>мир</strong>!</p>';
    const result = sanitizeHtml(clean);
    expect(result.changed).toBe(false);
    expect(result.notes).toEqual([]);
  });
});

describe("htmlToText и textToHtml", () => {
  it("достаёт текст и раскрывает сущности", () => {
    expect(htmlToText("<p>a &amp; b<br>c&nbsp;d</p>")).toBe("a & b c d");
    expect(decodeHtmlEntities("&lt;b&gt; &#1055;&#x440;")).toBe("<b> Пр");
  });

  it("превращает текст в абзацы и экранирует разметку", () => {
    expect(textToHtml("первый\nстрока\n\nвторой <b>")).toBe(
      "<p>первый<br>строка</p><p>второй &lt;b&gt;</p>",
    );
    expect(textToHtml("   ")).toBe("");
  });
});
