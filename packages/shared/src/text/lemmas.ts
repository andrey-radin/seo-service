/**
 * Лемматизация: baseline на суффиксных правилах (ТЗ §19, spike F3).
 * Цель спайка — ≥95% на 200 фразах эталона владельца. Пока это каркас:
 * LLM для лемм не используется; при недостижении порога — pymorphy3-сайдкар
 * за job-контрактом (единственное исключение TS-only, по согласованию).
 */

export const LEMMATIZER_VERSION = "baseline-0.1.0";

export const RU_STOPWORDS: ReadonlySet<string> = new Set([
  "и", "в", "во", "не", "что", "он", "на", "я", "с", "со", "как", "а", "то", "все", "она",
  "так", "его", "но", "да", "ты", "к", "у", "же", "вы", "за", "бы", "по", "только", "ее",
  "мне", "было", "вот", "от", "меня", "еще", "нет", "о", "из", "ему", "теперь", "когда",
  "даже", "ну", "вдруг", "ли", "если", "уже", "или", "ни", "быть", "был", "него", "до",
  "вас", "нибудь", "опять", "уж", "вам", "ведь", "там", "потом", "себя", "ничего", "ей",
  "может", "они", "тут", "где", "есть", "надо", "ней", "для", "мы", "тебя", "их", "чем",
  "была", "сам", "чтоб", "без", "будто", "чего", "раз", "тоже", "себе", "под", "будет",
  "ж", "тогда", "кто", "этот", "того", "потому", "этого", "какой", "совсем", "ним",
  "здесь", "этом", "один", "почти", "мой", "тем", "чтобы", "нее", "сейчас", "были", "куда",
  "зачем", "всех", "никогда", "можно", "при", "наконец", "два", "об", "другой", "хоть",
  "после", "над", "больше", "тот", "через", "эти", "нас", "про", "всего", "них", "какая",
  "много", "разве", "три", "эту", "моя", "впрочем", "хорошо", "свою", "этой", "перед",
  "иногда", "лучше", "чуть", "том", "нельзя", "такой", "им", "более", "всегда", "конечно",
  "всю", "между", "это",
]);

const IRREGULAR: Record<string, string> = {
  люди: "человек",
  человек: "человек",
  человека: "человек",
  человеку: "человек",
  человеком: "человек",
  детей: "ребенок",
  ребенок: "ребенок",
  дети: "ребенок",
  годы: "год",
  года: "год",
  лет: "год",
  деньги: "деньги",
  денег: "деньги",
  время: "время",
  времени: "время",
  имя: "имя",
  имена: "имя",
  путь: "путь",
  пути: "путь",
  стать: "стать",
  стал: "стать",
  стала: "стать",
  стали: "стать",
  быть: "быть",
  был: "быть",
  была: "быть",
  были: "быть",
  есть: "быть",
  идет: "идти",
  идут: "идти",
  шел: "идти",
  шла: "идти",
};

const ENDINGS: readonly string[] = [
  // прилагательные / причастия
  "ейшими", "ейший", "айший", "ейшая", "ейшее", "ейшие", "ейшего", "ейшему",
  "ого", "его", "ому", "ему", "ыми", "ими", "ая", "яя", "ое", "ее", "ые", "ие",
  "ую", "юю", "ым", "им", "ых", "их", "ый", "ий", "ой",
  // глаголы
  "ироваться", "ироваться", "ываться", "иваться", "оваться", "еваться",
  "ировать", "ывать", "ивать", "овать", "евать",
  "аться", "яться", "иться", "еться",
  "ются", "ится", "атся", "ятся", "ешься", "ишься",
  "ться", "тся", "ешь", "ишь", "ите", "ите", "ете",
  "ила", "или", "ило", "ала", "али", "ало", "яла", "яли", "ела", "ели",
  "ить", "ать", "ять", "еть", "уть", "ыть", "ить", "им", "ем", "ут", "ют", "ат", "ят",
  "ил", "ал", "ял", "ел", "ла", "ли", "ло",
  // существительные
  "ями", "ами", "ов", "ев", "ей", "ой", "ах", "ях", "ам", "ям", "ом", "ем",
  "ий", "ия", "ию", "ии", "ье", "ья", "ью",
  "ы", "и", "а", "я", "о", "е", "у", "ю", "ь",
];

const MIN_STEM = 3;

export function normalizeWord(word: string): string {
  return word.trim().toLowerCase().replace(/ё/g, "е");
}

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/ё/g, "е")
    .split(/[^a-zа-я0-9-]+/u)
    .map((token) => token.replace(/^-+|-+$/g, ""))
    .filter((token) => token.length > 0);
}

export function lemma(word: string): string {
  const normalized = normalizeWord(word);
  if (!normalized) return "";
  if (/^\d+$/.test(normalized)) return normalized;

  // Только собственные ключи: `IRREGULAR["constructor"]` иначе вернул бы
  // `Object` из прототипа, и в леммы попадала бы функция (тексты про
  // JavaScript с словом «constructor» это ловили).
  if (Object.hasOwn(IRREGULAR, normalized)) {
    const irregular = IRREGULAR[normalized];
    if (irregular !== undefined) return irregular;
  }

  for (const ending of ENDINGS) {
    if (normalized.length - ending.length < MIN_STEM) continue;
    if (normalized.endsWith(ending)) {
      const stem = normalized.slice(0, normalized.length - ending.length);
      // Односложные основы не трогаем: кот/коты → кот.
      if (stem.length < MIN_STEM) continue;
      return stem;
    }
  }
  return normalized;
}

export interface LemmatizeOptions {
  dropStopwords?: boolean;
  /** Минимальная длина токена (по умолчанию 2). */
  minLength?: number;
}

export interface LemmatizedPhrase {
  original: string;
  tokens: string[];
  lemmas: string[];
  /** Маска кластера: уникальные леммы, отсортированные. */
  mask: string;
}

export function lemmatizePhrase(phrase: string, options: LemmatizeOptions = {}): LemmatizedPhrase {
  const minLength = options.minLength ?? 2;
  const tokens = tokenize(phrase).filter((token) => token.length >= minLength);
  const filtered = options.dropStopwords ? tokens.filter((token) => !RU_STOPWORDS.has(token)) : tokens;
  const lemmas = filtered.map((token) => lemma(token));
  return {
    original: phrase,
    tokens,
    lemmas,
    mask: [...new Set(lemmas)].sort().join(" "),
  };
}

export function dedupeByLemma(phrases: readonly string[], dropStopwords = false): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const phrase of phrases) {
    const { mask } = lemmatizePhrase(phrase, { dropStopwords });
    const key = mask || phrase.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(phrase.trim());
  }
  return result;
}
