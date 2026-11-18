import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";

/**
 * AES-256-GCM at-rest (ТЗ §8). Порт auth/crypto.ts:37-52 (AutoSEO).
 * Master-key: файл вне БД/git, формат 32 байта base64, версия в env.
 */

export const MASTER_KEY_BYTES = 32;
const IV_BYTES = 12;

export interface MasterKey {
  version: number;
  key: Buffer;
}

export interface EncryptedPayload {
  ciphertext: string;
  iv: string;
  tag: string;
  keyVersion: number;
}

export class CryptoConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CryptoConfigError";
  }
}

export function parseMasterKey(raw: string, version: number): MasterKey {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new CryptoConfigError("Master key is empty");
  }
  const key = Buffer.from(trimmed, "base64");
  if (key.length !== MASTER_KEY_BYTES) {
    throw new CryptoConfigError(
      `Master key must decode to ${MASTER_KEY_BYTES} bytes, got ${key.length}`,
    );
  }
  if (!Number.isInteger(version) || version < 1) {
    throw new CryptoConfigError(`Invalid master key version: ${version}`);
  }
  return { version, key };
}

export function loadMasterKey(path: string, version: number): MasterKey {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    throw new CryptoConfigError(
      `Cannot read master key at ${path}: ${error instanceof Error ? error.message : "unknown"}`,
    );
  }
  return parseMasterKey(raw, version);
}

/**
 * Проверка прав доступа к файлу master-key. Windows: ACL проверяет install-скрипт
 * (icacls); здесь — только POSIX-биты. Не логировать содержимое.
 */
export function assertMasterKeyPermissions(path: string): void {
  if (process.platform === "win32") return;
  const mode = statSync(path).mode & 0o777;
  if ((mode & 0o077) !== 0) {
    throw new CryptoConfigError(
      `Master key ${path} is accessible by group/others (mode ${mode.toString(8)}); chmod 600 required`,
    );
  }
}

function aad(version: number): Buffer {
  return Buffer.from(`seo-service:v${version}`, "utf8");
}

export function encryptSecret(plaintext: string, key: MasterKey): EncryptedPayload {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key.key, iv);
  cipher.setAAD(aad(key.version));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    keyVersion: key.version,
  };
}

export function decryptSecret(payload: EncryptedPayload, keys: ReadonlyMap<number, MasterKey>): string {
  const key = keys.get(payload.keyVersion);
  if (!key) {
    throw new CryptoConfigError(`No master key for version ${payload.keyVersion}`);
  }
  const iv = Buffer.from(payload.iv, "base64");
  if (iv.length !== IV_BYTES) {
    throw new CryptoConfigError("Invalid IV length");
  }
  const decipher = createDecipheriv("aes-256-gcm", key.key, iv);
  decipher.setAAD(aad(payload.keyVersion));
  decipher.setAuthTag(Buffer.from(payload.tag, "base64"));
  try {
    return Buffer.concat([
      decipher.update(Buffer.from(payload.ciphertext, "base64")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    // Не раскрываем детали: повреждённый шифртекст/ключ.
    throw new CryptoConfigError("Cannot decrypt secret (integrity check failed)");
  }
}

/** Canary для /healthz: ключ читается и валиден, содержимое не логируется. */
export function masterKeyCanary(keys: ReadonlyMap<number, MasterKey>): boolean {
  const [first] = [...keys.values()];
  if (!first) return false;
  const probe = "healthz-canary";
  try {
    return decryptSecret(encryptSecret(probe, first), keys) === probe;
  } catch {
    return false;
  }
}

export function generateMasterKeyBase64(): string {
  return randomBytes(MASTER_KEY_BYTES).toString("base64");
}
