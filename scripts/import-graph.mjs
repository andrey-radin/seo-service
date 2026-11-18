#!/usr/bin/env node
/**
 * Gate: граф импортов между workspace-пакетами (§23.7, §28.2).
 * Запрещены:
 *   - кольцевые зависимости между пакетами;
 *   - клиентские (web) компоненты, импортирующие node-only пакеты (shared/db).
 * Порядок слоёв: shared → {core,db,tools,crawler,...} → apps.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PKGS = resolve(ROOT, "packages");
const APPS = resolve(ROOT, "apps");

// Запрещены кольцевые зависимости и node-only импорты из клиентских компонентов.
const problems = [];

function collect(fsPath) {
  const entries = [];
  const stat = statSync(fsPath);
  if (stat.isDirectory()) {
    for (const entry of readdirSync(fsPath)) {
      if (entry === "node_modules" || entry === "dist" || entry === ".next") continue;
      entries.push(...collect(resolve(fsPath, entry)));
    }
  } else if (/\.(ts|tsx|mjs)$/.test(fsPath)) {
    entries.push(fsPath);
  }
  return entries;
}

function dependents(fsPath) {
  const text = readFileSync(fsPath, "utf8");
  const imports = [...text.matchAll(/from\s+["'](@seo\/[a-z0-9-]+)[/"]/g)].map((match) => match[1]);
  const dynamic = [...text.matchAll(/import\(["'](@seo\/[a-z0-9-]+)[/"]/g)].map((match) => match[1]);
  return new Set([...imports, ...dynamic]);
}

const pkgCache = new Map();
for (const [dir] of [[PKGS, "packages"], [APPS, "apps"]]) {
  if (!isDir(dir)) continue;
  for (const name of readdirSync(dir)) {
    const full = resolve(dir, name);
    if (!isDir(full)) continue;
    pkgCache.set(name, { dir: full });
  }
}

function isDir(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

// 1) Круговая проверка между пакетами: строим граф и ищем циклы.
const adj = new Map();

for (const [name, info] of pkgCache) {
  const files = collect(info.dir);
  for (const file of files) {
    for (const dep of dependents(file)) {
      const depName = dep.replace("@seo/", "");
      if (!adj.has(name)) adj.set(name, new Set());
      adj.get(name).add(depName);
    }
  }
}

function findCycle() {
  const visiting = new Set();
  const done = new Set();
  const stack = [];
  const visit = (node) => {
    if (done.has(node)) return null;
    if (visiting.has(node)) return [...stack, node];
    visiting.add(node);
    stack.push(node);
    for (const next of adj.get(node) ?? []) {
      if (!adj.has(next)) continue;
      const cycle = visit(next);
      if (cycle) return cycle;
    }
    stack.pop();
    visiting.delete(node);
    done.add(node);
    return null;
  };
  for (const node of adj.keys()) {
    const cycle = visit(node);
    if (cycle) {
      return cycle.map((name) => `@seo/${name}`).join(" → ");
    }
  }
  return null;
}

const cycle = findCycle();
if (cycle) problems.push(`кольцевая зависимость: ${cycle}`);

// 2) Только клиентские компоненты ("use client") не должны импортировать node-only.
const webRoot = resolve(APPS, "web");
if (isDir(webRoot)) {
  for (const file of collect(webRoot)) {
    if (!file.endsWith(".tsx") && !file.endsWith(".ts")) continue;
    if (file.includes("src/app/api")) continue; // server-роуты
    const text = readFileSync(file, "utf8");
    if (!text.includes('"use client"') && !text.includes("'use client'")) continue;
    for (const dep of dependents(file)) {
      if (dep === "@seo/shared" || dep === "@seo/db" || dep === "@seo/core") {
        problems.push(`client импорт node-only: ${file.replace(ROOT, "")} → ${dep}`);
      }
    }
  }
}

if (problems.length > 0) {
  process.stderr.write("import-graph: найдены нарушения:\n");
  for (const problem of problems) process.stderr.write(`  - ${problem}\n`);
  process.exit(1);
}

process.stdout.write("import-graph: граф корректен, циклов нет ✓\n");
process.exit(0);
