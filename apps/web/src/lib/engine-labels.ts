/** Человекочитаемые названия ИИ-движков для графиков и форм. */
export const ENGINE_LABELS: Record<string, string> = {
  yandex: "Яндекс",
  alisa: "Алиса",
  google: "Google",
  gemini: "Gemini",
  chatgpt: "ChatGPT",
  claude: "Claude",
  perplexity: "Perplexity",
  deepseek: "DeepSeek",
  qwen: "Qwen",
  gigachat: "GigaChat",
};

export function engineLabel(engine: string): string {
  return ENGINE_LABELS[engine] ?? engine;
}
