import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { createEvidenceCas, evidenceRelPath, sha256Of } from "./cas";

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), "seo-evidence-"));
}

describe("createEvidenceCas", () => {
  it("кладёт объект по sha256 и сохраняет содержимое", () => {
    const root = tempRoot();
    const cas = createEvidenceCas(root);
    const object = cas.put("hello", { ext: "json" });

    expect(object.sha256).toBe(sha256Of("hello"));
    expect(object.path).toBe(evidenceRelPath(object.sha256, "json", true));
    expect(object.path.endsWith(".json.gz")).toBe(true);
    expect(object.reused).toBe(false);

    const stored = readFileSync(cas.locate(object.path));
    expect(gunzipSync(stored).toString("utf8")).toBe("hello");
    rmSync(root, { recursive: true, force: true });
  });

  it("не перезаписывает файл с тем же sha и помечает reused", () => {
    const root = tempRoot();
    const cas = createEvidenceCas(root);
    const first = cas.put("same", { ext: "json" });
    const second = cas.put("same", { ext: "json" });

    expect(second.sha256).toBe(first.sha256);
    expect(second.path).toBe(first.path);
    expect(second.reused).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  it("sha считается по исходным байтам, а не по gzip-обёртке", () => {
    const root = tempRoot();
    const cas = createEvidenceCas(root);
    const gzipped = cas.put("payload", { ext: "json", gzip: true });
    const plain = cas.put("payload", { ext: "json", gzip: false });

    expect(plain.sha256).toBe(gzipped.sha256);
    expect(plain.path).toContain(".json");
    expect(plain.path.endsWith(".gz")).toBe(false);
    expect(readFileSync(cas.locate(plain.path), "utf8")).toBe("payload");
    expect(existsSync(cas.locate(gzipped.path))).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  it("locate не выпускает за пределы корня CAS", () => {
    const root = tempRoot();
    const cas = createEvidenceCas(root);
    expect(() => cas.locate("../outside.txt")).toThrowError(/за пределы/);
    expect(() => cas.locate(".")).toThrowError(/за пределы/);
    rmSync(root, { recursive: true, force: true });
  });

  it("раскладывает файлы по двум первым символам sha", () => {
    const cas = createEvidenceCas(tempRoot());
    const object = cas.put(Buffer.from("abc"), { ext: "bin", gzip: false });
    expect(object.path.startsWith(`${object.sha256.slice(0, 2)}/`)).toBe(true);
  });
});
