import { describe, expect, it } from "vitest";
import { generateMasterKeyBase64, parseMasterKey } from "@seo/shared";
import {
  decryptProjectCredential,
  encryptProjectCredential,
  projectCredentialView,
  PROJECT_CREDENTIAL_PROVIDERS,
} from "./credentials";

const key = parseMasterKey(generateMasterKeyBase64(), 1);

describe("project credentials", () => {
  it("поддерживает только Вебмастер и Метрику в этом срезе", () => {
    expect(PROJECT_CREDENTIAL_PROVIDERS).toEqual(["yandex_webmaster", "yandex_metrika"]);
  });

  it("шифрует секрет AES-256-GCM и не хранит plaintext", () => {
    const enc = encryptProjectCredential({ token: "secret-token-123" }, key);
    expect(enc.ciphertext).not.toContain("secret-token-123");
    expect(enc.iv).not.toContain("secret-token-123");
    expect(enc.tag).not.toContain("secret-token-123");
    expect(enc.keyVersion).toBe(1);
    expect(decryptProjectCredential(enc, new Map([[1, key]]))).toEqual({ token: "secret-token-123" });
  });

  it("safe view не содержит секреты/шифртекст", () => {
    const view = projectCredentialView({
      id: "c1",
      workspaceId: "w1",
      projectId: "p1",
      scope: "project",
      provider: "yandex_webmaster",
      kind: "oauth",
      status: "valid",
      lastCheckedAt: new Date("2026-11-30T00:00:00Z"),
      createdAt: new Date("2026-11-30T00:00:00Z"),
      ciphertext: "SECRET_CIPHERTEXT",
      iv: "SECRET_IV",
      tag: "SECRET_TAG",
      keyVersion: 1,
      meta: { token: "SECRET_META" },
    });
    expect(view).toMatchObject({ id: "c1", provider: "yandex_webmaster", configured: true });
    expect(JSON.stringify(view)).not.toContain("SECRET_");
    expect("ciphertext" in view).toBe(false);
    expect("iv" in view).toBe(false);
    expect("tag" in view).toBe(false);
    expect("meta" in view).toBe(false);
  });
});
