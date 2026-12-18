import { describe, expect, it } from "vitest";
import {
  analyzeGeo,
  classifyIntent,
  commerciality,
  hasCommercialSignal,
  themeWords,
} from "./query-analysis";

/** F-T2-09 (§17.2–17.3): формулы интента, коммерциализации и гео-анализа. */

describe("classifyIntent (§17.3)", () => {
  it("транзакционные маркеры → transactional", () => {
    expect(classifyIntent("купить пластиковые окна")).toBe("transactional");
    expect(classifyIntent("окна цена с доставкой")).toBe("transactional");
    expect(classifyIntent("buy windows online")).toBe("transactional");
  });

  it("вопросы и инструкции → informational", () => {
    expect(classifyIntent("как выбрать пластиковые окна")).toBe("informational");
    expect(classifyIntent("что такое энергосбережение")).toBe("informational");
    expect(classifyIntent("how to install windows")).toBe("informational");
  });

  it("обзоры и сравнения → commercial", () => {
    expect(classifyIntent("лучшие окна рейтинг")).toBe("commercial");
    expect(classifyIntent("отзывы о пластиковых окнах")).toBe("commercial");
  });

  it("бренд/вход → navigational", () => {
    expect(classifyIntent("личный кабинет rehau")).toBe("navigational");
    expect(classifyIntent("официальный сайт окон")).toBe("navigational");
  });

  it("без маркеров → unknown", () => {
    expect(classifyIntent("пластиковые окна")).toBe("unknown");
    expect(classifyIntent("")).toBe("unknown");
  });

  it("английские коммерческие маркеры тоже работают", () => {
    expect(classifyIntent("seo pricing")).toBe("transactional");
    expect(classifyIntent("seo services")).toBe("commercial");
  });

  it("ничья разрешается порядком: transactional важнее commercial", () => {
    expect(classifyIntent("купить лучшие окна")).toBe("transactional");
  });
});

describe("commerciality (§17.3)", () => {
  it("доля коммерческих сниппетов + реклама", () => {
    const result = commerciality({
      top: [
        { title: "Купить окна", snippet: "Цена от 10 000" },
        { title: "Окна под ключ", snippet: "Заказать монтаж" },
        { title: "Окна", snippet: "Обзор технологий" },
        { title: "Окна", snippet: "Как выбрать" },
      ],
      ads: 3,
    });
    expect(result.commercialShare).toBe(0.5);
    expect(result.adsFactor).toBe(1);
    // 0.6*0.5 + 0.4*1 = 0.7
    expect(result.score).toBe(70);
  });

  it("без рекламы вес перераспределяется на сниппеты, а не обнуляется", () => {
    const result = commerciality({
      top: [{ title: "Купить окна", snippet: "Цена" }],
      ads: null,
    });
    expect(result.commercialShare).toBe(1);
    expect(result.score).toBe(100);
  });

  it("нет ни выдачи, ни рекламы → null, а не 0", () => {
    const result = commerciality({ top: [], ads: null });
    expect(result.score).toBeNull();
    expect(result.commercialShare).toBeNull();
  });

  it("реклама без выдачи даёт ненулевой вклад", () => {
    const result = commerciality({ top: [], ads: 1 });
    expect(result.score).toBe(33);
  });

  it("коммерческий сигнал ищется по тексту без учёта регистра", () => {
    expect(hasCommercialSignal("КУПИТЬ со скидкой")).toBe(true);
    expect(hasCommercialSignal("История архитектуры")).toBe(false);
  });
});

describe("analyzeGeo (§17.2)", () => {
  const top = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, index) => `https://${prefix}/${index + 1}`);

  it("одинаковые выдачи → overlap 1, федеральный уровень", () => {
    const result = analyzeGeo(top("a", 10), top("a", 10));
    expect(result.overlap).toBe(1);
    expect(result.competition).toBe(100);
    expect(result.level).toBe("high");
    expect(result.localization).toBe("federal");
    expect(result.geoDependence).toBe(0);
  });

  it("нет пересечения → overlap 0, локальный уровень", () => {
    const result = analyzeGeo(top("a", 10), top("b", 10));
    expect(result.overlap).toBe(0);
    expect(result.competition).toBe(0);
    expect(result.level).toBe("low");
    expect(result.localization).toBe("local");
    expect(result.geoDependence).toBe(1);
  });

  it("4 из 10 → средняя конкурентность и региональная локализация", () => {
    const result = analyzeGeo(top("a", 10), top("a", 4));
    expect(result.overlap).toBe(0.4);
    expect(result.competition).toBe(40);
    expect(result.level).toBe("medium");
    expect(result.localization).toBe("regional");
    expect(result.geoDependence).toBe(0.6);
  });

  it("короткая выдача: делитель — фактическая длина, а не 10", () => {
    const result = analyzeGeo(["https://a/1", "https://a/2"], ["https://a/1"]);
    expect(result.overlap).toBe(0.5);
  });
});

describe("themeWords (§17.3)", () => {
  it("считает леммы заголовков/сниппетов и отбрасывает стоп-слова", () => {
    const words = themeWords([
      { title: "Пластиковые окна", snippet: "Монтаж окон под ключ" },
      { title: "Окно ПВХ", snippet: "Монтаж и обслуживание" },
    ]);
    const map = new Map(words.map((word) => [word.lemma, word.count]));
    expect(map.get("окн")).toBe(2);
    expect(map.get("монтаж")).toBe(2);
    // «под» и «и» — стоп-слова, в словарь не попадают.
    expect([...map.keys()]).not.toContain("под");
    expect([...map.keys()]).not.toContain("и");
  });

  it("порог частоты и лимит соблюдаются", () => {
    const words = themeWords(
      [
        { title: "окна окна монтаж" },
        { title: "окна монтаж профиль" },
      ],
      { minCount: 2, limit: 1 },
    );
    expect(words).toHaveLength(1);
    expect(words[0]?.count).toBeGreaterThanOrEqual(2);
  });

  it("порядок детерминирован: частота, затем алфавит", () => {
    const words = themeWords([
      { title: "профиль окна" },
      { title: "профиль окна" },
    ]);
    expect(words.map((word) => word.lemma)).toEqual(["окн", "профил"]);
  });
});
