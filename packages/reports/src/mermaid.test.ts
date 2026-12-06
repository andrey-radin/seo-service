import { describe, expect, it } from "vitest";
import { renderMermaidPng } from "./mermaid";

/** Спека docx-mermaid: Mermaid → PNG для вставки в DOCX. */

describe("renderMermaidPng", () => {
  it("graph LR → PNG с пропорциями исходника", async () => {
    const result = await renderMermaidPng(
      "graph LR\n  A[Семантика] --> B[Контент] --> C[Публикация]",
    );
    expect(result).not.toBeNull();
    expect(result!.png.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    expect(result!.widthPx).toBeGreaterThan(0);
    expect(result!.heightPx).toBeGreaterThan(0);
    expect(result!.widthPx / result!.heightPx).toBeGreaterThan(2); // широкий граф
  });

  it("битый mermaid → null, без исключения", async () => {
    expect(await renderMermaidPng("это не mermaid {{{")).toBeNull();
  });
});
