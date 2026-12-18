import type { NeuroSnapshot } from "@seo/neuro";
import type { EvidenceObjectRecord } from "@seo/db";
import { type EvidenceCas, createEvidenceCas } from "./cas";
import { DEFAULT_EVIDENCE_RETENTION_DAYS, retentionExpiry, type EvidenceRecorder } from "./page";

/**
 * F-T2-18 §13.3: evidence нейро-проверки — ответ HTML + извлечённый текст +
 * скриншот. Скриншот хранится отдельным объектом: base64 внутри JSON раздувал
 * бы один и тот же ответ в разы.
 */

export const NEURO_ANSWER_EVIDENCE_KIND = "neuro_answer";
export const NEURO_SCREENSHOT_EVIDENCE_KIND = "neuro_screenshot";

export const MAX_NEURO_EVIDENCE_HTML_CHARS = 2_000_000;
export const MAX_NEURO_EVIDENCE_TEXT_CHARS = 200_000;

export interface NeuroAnswerBundle {
  engine: string;
  promptText: string;
  finalUrl: string;
  capturedAt: string;
  html: string;
  htmlTruncated: boolean;
  text: string;
  textTruncated: boolean;
  links: ReadonlyArray<{ href: string; text: string }>;
  screenshotRef: string | null;
}

export interface NeuroEvidenceRefs {
  answerRef: string | null;
  screenshotRef: string | null;
}

export interface NeuroEvidenceSink {
  record(snapshot: NeuroSnapshot, promptText: string): Promise<NeuroEvidenceRefs>;
}

export interface NeuroEvidenceSinkOptions {
  cas: EvidenceCas;
  recorder: EvidenceRecorder;
  retentionDays?: number;
  now?: () => Date;
}

export function createNeuroEvidenceSink(
  options: NeuroEvidenceSinkOptions,
): NeuroEvidenceSink {
  const { cas, recorder } = options;
  const retentionDays = options.retentionDays ?? DEFAULT_EVIDENCE_RETENTION_DAYS;
  const now = options.now ?? (() => new Date());

  const record = async (record: EvidenceObjectRecord): Promise<void> => {
    await recorder.recordEvidence(record);
  };

  return {
    async record(snapshot, promptText) {
      const expiresAt = retentionExpiry(retentionDays, now());
      let screenshotRef: string | null = null;

      if (snapshot.screenshotBase64 !== null) {
        const shot = cas.put(Buffer.from(snapshot.screenshotBase64, "base64"), {
          ext: "png",
          gzip: false,
        });
        await record({
          sha256: shot.sha256,
          kind: NEURO_SCREENSHOT_EVIDENCE_KIND,
          size: shot.size,
          path: shot.path,
          redacted: true,
          expiresAt,
        });
        screenshotRef = shot.sha256;
      }

      const html = snapshot.html.slice(0, MAX_NEURO_EVIDENCE_HTML_CHARS);
      const text = snapshot.text.slice(0, MAX_NEURO_EVIDENCE_TEXT_CHARS);
      const bundle: NeuroAnswerBundle = {
        engine: snapshot.engine,
        promptText,
        finalUrl: snapshot.finalUrl,
        capturedAt: snapshot.capturedAt,
        html,
        htmlTruncated: html.length !== snapshot.html.length,
        text,
        textTruncated: text.length !== snapshot.text.length,
        links: snapshot.links,
        screenshotRef,
      };
      const object = cas.put(JSON.stringify(bundle), { ext: "json", gzip: true });
      await record({
        sha256: object.sha256,
        kind: NEURO_ANSWER_EVIDENCE_KIND,
        size: object.size,
        path: object.path,
        redacted: true,
        expiresAt,
      });

      return { answerRef: object.sha256, screenshotRef };
    },
  };
}

export interface NeuroEvidenceSinkConfig {
  evidenceDir: string;
  recorder: EvidenceRecorder;
  retentionDays?: number;
  now?: () => Date;
}

export function createNeuroEvidenceSinkFromDir(
  config: NeuroEvidenceSinkConfig,
): NeuroEvidenceSink {
  return createNeuroEvidenceSink({
    cas: createEvidenceCas(config.evidenceDir),
    recorder: config.recorder,
    ...(config.retentionDays === undefined ? {} : { retentionDays: config.retentionDays }),
    ...(config.now === undefined ? {} : { now: config.now }),
  });
}
