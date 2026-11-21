import { existsSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  SKILL_KINDS,
  SKILL_STATUSES,
  SKILL_TRIAGE,
  dependencyClosure,
  getSkill,
  listByKind,
  listSkills,
  listWave,
  skillsByStatus,
} from "./triage";

/**
 * F4/§21: реестр триажа навыков — контракт для каталога, волн и разблокировки.
 * Тест держит реестр в согласии с донорским каталогом: 24 навыка в скоупе,
 * зависимости без висячих ссылок, волна 1 не меньше 8–12 критичных.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SKILLS_DIR = resolve(HERE, "../skills");

describe("SKILL_TRIAGE — состав", () => {
  it("24 навыка в скоупе + smm-groups вне скоупа", () => {
    expect(listSkills()).toHaveLength(24);
    expect(listSkills({ includeOutOfScope: true })).toHaveLength(25);
    expect(getSkill("smm-groups")?.inScope).toBe(false);
  });

  it("skillId уникальны", () => {
    const ids = SKILL_TRIAGE.map((skill) => skill.skillId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("каждый skillId есть в донорском каталоге (SKILL.md или скрипт)", () => {
    // `content-factory` в доноре без SKILL.md — это Python-скрипт, но навык.
    const dirs = readdirSync(SKILLS_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    for (const skill of SKILL_TRIAGE) {
      expect(dirs).toContain(skill.skillId);
    }
  });

  it("каталог без записей в триаже не остаётся", () => {
    const dirs = readdirSync(SKILLS_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    const known = new Set(SKILL_TRIAGE.map((skill) => skill.skillId));
    for (const dir of dirs) {
      expect(known.has(dir), `навык ${dir} не описан в триаже`).toBe(true);
    }
  });
});

describe("SKILL_TRIAGE — зависимости", () => {
  it("нет висячих ссылок: каждая зависимость — известный навык", () => {
    for (const skill of SKILL_TRIAGE) {
      for (const dependency of skill.dependsOn) {
        expect(getSkill(dependency), `${skill.skillId} → ${dependency}`).not.toBeNull();
      }
    }
  });

  it("нет самозависимостей", () => {
    for (const skill of SKILL_TRIAGE) {
      expect(skill.dependsOn).not.toContain(skill.skillId);
    }
  });

  it("dependencyClosure транзитивен и не зацикливается", () => {
    // seo-articles ← seo-topics ← wordstat, seo-metatags ← wordstat
    expect(dependencyClosure("seo-articles")).toEqual(
      expect.arrayContaining(["seo-topics", "wordstat", "seo-metatags", "seo-metatags-extract"]),
    );
    expect(dependencyClosure("adresa-stranits")).toEqual([]);
    expect(dependencyClosure("unknown-skill")).toEqual([]);
  });
});

describe("SKILL_TRIAGE — волны и статусы", () => {
  it("волна 1 — не меньше 8 критичных навыков", () => {
    expect(listWave(1).length).toBeGreaterThanOrEqual(8);
  });

  it("волна 2 непустая, волны только 1 и 2", () => {
    expect(listWave(2).length).toBeGreaterThan(0);
    for (const skill of SKILL_TRIAGE) {
      expect([1, 2]).toContain(skill.wave);
    }
  });

  it("каждый blocked объяснён заметкой (иначе непонятно, чего ждём)", () => {
    const blocked = skillsByStatus("blocked");
    expect(blocked.length).toBeGreaterThan(0);
    for (const skill of blocked) {
      expect(skill.note, `${skill.skillId} без note`).toBeTruthy();
    }
  });

  it("done указывает, чем именно закрыт", () => {
    for (const skill of skillsByStatus("done")) {
      expect(skill.coveredBy, `${skill.skillId} без coveredBy`).toBeTruthy();
    }
  });

  it("тип работы — из закрытого списка §21", () => {
    for (const kind of SKILL_KINDS) {
      expect(listByKind(kind).length).toBeGreaterThan(0);
    }
    for (const skill of SKILL_TRIAGE) {
      expect(SKILL_KINDS).toContain(skill.kind);
      expect(SKILL_STATUSES).toContain(skill.status);
    }
  });
});

describe("SKILL_TRIAGE — фикстуры донора", () => {
  it("24 каталога с SKILL.md (content-factory — скрипт без SKILL.md)", () => {
    const dirs = readdirSync(SKILLS_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    const withSkillMd = dirs.filter((dir) => existsSync(resolve(SKILLS_DIR, dir, "SKILL.md")));
    expect(withSkillMd).toHaveLength(24);
    expect(dirs).toContain("content-factory");
    expect(withSkillMd).not.toContain("content-factory");
  });
});
