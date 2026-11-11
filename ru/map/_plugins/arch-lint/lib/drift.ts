import { execFile } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { Abstraction } from "../edlint/core/abstraction.ts";

/**
 * «Расхождения» — где рвётся цепочка «абстракция в `evo.config.ts` → раздел доки → запись в логе
 * решений». Абстракция ссылается на свой раздел полем `meta.doc` («путь/от/корня.md#Раздел»),
 * раздел — на запись лога обычной markdown-ссылкой. Плагин подталкивает вести доки и лог: правка
 * конфига без новой записи в логе — тоже расхождение.
 */

export type DriftKind = "no-doc" | "no-file" | "no-section" | "no-decision" | "config-after-log" | "no-log";

export interface DriftItem {
  kind: DriftKind;
  message: string;
  /** Абстракция — путём шаблонов от корня конфига: `packages/*` → `src/features`. */
  abstraction?: string;
  /** Ссылка на доку, как в `meta.doc`. */
  doc?: string;
  /** Что открыть: файл доки, конфиг или папку лога — абсолютным путём. */
  link: string;
  /** Строка в файле `link`, с 1. */
  line?: number;
}

/** Абстракции конфига с путём шаблонов от корня — каждая один раз, даже если стоит под несколькими шаблонами. */
export function abstractionsOf(root: Abstraction): { abstraction: Abstraction; path: string }[] {
  const seen = new Set<Abstraction>();
  const out: { abstraction: Abstraction; path: string }[] = [];
  const walk = (at: Abstraction, path: string) => {
    if (seen.has(at)) return;
    seen.add(at);
    out.push({ abstraction: at, path });
    for (const [matcher, child] of Object.entries(at.children)) {
      walk(child, path ? `${path} → ${matcher}` : matcher);
    }
  };
  walk(root, "");
  return out;
}

/** `ru/docs/x.md#Раздел` → файл и раздел. Раздел — текст заголовка или его якорь. */
export function parseDocRef(ref: string): { file: string; section?: string } {
  const hash = ref.indexOf("#");
  if (hash === -1) return { file: ref.trim() };
  const section = decode(ref.slice(hash + 1)).trim();
  return { file: ref.slice(0, hash).trim(), ...(section ? { section } : {}) };
}

/** Якорь заголовка, как у GitHub: строчные, без знаков, пробелы — дефисами. Кириллица остаётся. */
export function slug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replaceAll(/`/g, "")
    .replaceAll(/[^\p{L}\p{N}\s_-]/gu, "")
    .replaceAll(/\s/g, "-");
}

export interface Heading {
  level: number;
  text: string;
  /** Строка заголовка, с 1. */
  line: number;
}

/** Заголовки markdown (`#`…`######`), кроме тех, что внутри блоков кода. */
export function headings(markdown: string): Heading[] {
  const out: Heading[] = [];
  let fence: string | undefined;
  markdown.split(/\r?\n/).forEach((raw, index) => {
    const fenceMark = /^\s*(```|~~~)/.exec(raw)?.[1];
    if (fenceMark) {
      fence = fence === undefined ? fenceMark : fence === fenceMark ? undefined : fence;
      return;
    }
    if (fence) return;
    const match = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(raw);
    if (match) out.push({ level: match[1]!.length, text: match[2]!, line: index + 1 });
  });
  return out;
}

/** Раздел по тексту заголовка или якорю: его строка и текст до следующего заголовка того же уровня или выше. */
export function findSection(markdown: string, section: string): { line: number; text: string } | undefined {
  const all = headings(markdown);
  const wanted = slug(section);
  const index = all.findIndex((heading) => heading.text.trim() === section.trim() || slug(heading.text) === wanted);
  if (index === -1) return undefined;
  const heading = all[index]!;
  const end = all.slice(index + 1).find((next) => next.level <= heading.level);
  const lines = markdown.split(/\r?\n/);
  return { line: heading.line, text: lines.slice(heading.line - 1, end ? end.line - 1 : lines.length).join("\n") };
}

/** Ссылки markdown из текста: `[подпись](цель)` и `<цель>` не в счёт кода. */
export function markdownLinks(text: string): string[] {
  const out: string[] = [];
  for (const match of text.matchAll(/\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) out.push(match[1]!);
  return out;
}

/** Ведёт ли хоть одна ссылка текста на запись в папке лога. */
export function linksToLog(text: string, docFile: string, logDir: string): boolean {
  return markdownLinks(text).some((target) => {
    if (/^[a-z]+:/i.test(target) || target.startsWith("#")) return false;
    const path = decode(target.replace(/#.*$/, ""));
    if (!path) return false;
    const absolute = isAbsolute(path) ? path : resolve(dirname(docFile), path);
    return absolute.startsWith(logDir + sep) && absolute.length > logDir.length + 1;
  });
}

export interface DocDriftInput {
  root: string;
  config: { root: Abstraction };
  /** Папка лога решений, абсолютная. */
  logDir: string;
  /** Текст файла; нет файла — `undefined`. */
  read: (path: string) => string | undefined;
  /** Конфиг — ссылкой у абстракции без доки. */
  configPath?: string;
}

/** Расхождения доков: без ссылки, ссылка в никуда, раздел без записи лога. Чистая — файлы читает `read`. */
export function docDrift({ root, config, logDir, read, configPath = "" }: DocDriftInput): DriftItem[] {
  const out: DriftItem[] = [];
  const checked = new Map<string, DriftItem | null>();
  for (const { abstraction, path } of abstractionsOf(config.root)) {
    const label = path ? `${abstraction.name} (${path})` : abstraction.name;
    const doc = abstraction.meta?.doc;
    if (typeof doc !== "string" || !doc.trim()) {
      out.push({
        kind: "no-doc",
        message: `У абстракции ${label} нет meta.doc — ссылки на раздел архитектурной доки`,
        abstraction: path || abstraction.name,
        link: configPath,
      });
      continue;
    }
    const { file, section } = parseDocRef(doc);
    const absolute = resolve(root, file);
    const key = `${absolute}#${section ?? ""}`;
    if (checked.has(key)) {
      const known = checked.get(key);
      if (known && known.kind !== "no-decision") out.push({ ...known, abstraction: path || abstraction.name });
      continue;
    }
    const text = read(absolute);
    let item: DriftItem | null = null;
    if (text === undefined) {
      item = { kind: "no-file", message: `${label}: доки ${file} нет`, doc, link: absolute };
    } else {
      const found = section === undefined ? { line: 1, text } : findSection(text, section);
      if (!found) {
        item = { kind: "no-section", message: `${label}: в ${file} нет раздела «${section}»`, doc, link: absolute };
      } else if (!linksToLog(found.text, absolute, logDir)) {
        item = {
          kind: "no-decision",
          message: `Раздел ${section ? `«${section}» ` : ""}${file} не ссылается на запись в логе решений`,
          doc,
          link: absolute,
          line: found.line,
        };
      }
    }
    checked.set(key, item);
    if (item) out.push({ ...item, abstraction: path || abstraction.name });
  }
  return out;
}

/** Что git знает о конфиге и логе: время последних коммитов и правки в рабочем дереве. */
export interface GitFacts {
  /** Время последнего коммита, где менялся конфиг, — секунды; не коммитился — нет. */
  configTime?: number;
  logTime?: number;
  configDirty: boolean;
  logDirty: boolean;
}

/** Расхождение «конфиг правили, а запись в лог не завели» по фактам git. */
export function configDrift(facts: GitFacts, { configPath, logDir }: { configPath: string; logDir: string }): DriftItem[] {
  const name = configPath.split(/[\\/]/).at(-1);
  if (facts.configDirty && !facts.logDirty) {
    return [
      {
        kind: "config-after-log",
        message: `${name} изменён в рабочем дереве, а в логе решений новой записи нет`,
        link: configPath,
      },
    ];
  }
  if (!facts.configDirty && !facts.logDirty && facts.configTime !== undefined && (facts.logTime ?? 0) < facts.configTime) {
    return [
      {
        kind: "config-after-log",
        message: `${name} закоммичен позже последней записи в логе решений (${relativeLog(logDir)})`,
        link: configPath,
      },
    ];
  }
  return [];
}

const relativeLog = (logDir: string) => logDir.split(/[\\/]/).slice(-2).join("/");

/** Факты git; не репозиторий или нет git — `undefined`, и проверка молчит. */
export async function gitFacts(root: string, configPath: string, logDir: string): Promise<GitFacts | undefined> {
  const config = relative(root, configPath).split(sep).join("/");
  const log = relative(root, logDir).split(sep).join("/");
  try {
    const [configTime, logTime, configStatus, logStatus] = await Promise.all([
      git(root, ["log", "-1", "--format=%ct", "--", config]),
      git(root, ["log", "-1", "--format=%ct", "--", log]),
      git(root, ["status", "--porcelain", "--untracked-files=all", "--", config]),
      git(root, ["status", "--porcelain", "--untracked-files=all", "--", log]),
    ]);
    return {
      ...(configTime.trim() ? { configTime: Number(configTime.trim()) } : {}),
      ...(logTime.trim() ? { logTime: Number(logTime.trim()) } : {}),
      configDirty: configStatus.trim() !== "",
      logDirty: logStatus.trim() !== "",
    };
  } catch {
    return undefined;
  }
}

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((done, fail) => {
    execFile("git", args, { cwd, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) =>
      error ? fail(error) : done(stdout),
    );
  });
}

export interface DriftInput {
  root: string;
  config: { root: Abstraction };
  configPath: string;
  /** Папка лога от корня проекта. */
  decisions: string;
}

/** Все расхождения проекта: доки и git. */
export async function drift({ root, config, configPath, decisions }: DriftInput): Promise<DriftItem[]> {
  const logDir = resolve(root, decisions);
  const out: DriftItem[] = [];
  if (!isFolder(logDir)) {
    out.push({ kind: "no-log", message: `Папки лога решений ${decisions} нет`, link: root });
  }
  out.push(...docDrift({ root, config, logDir, read: readText, configPath }));
  const facts = await gitFacts(root, configPath, logDir);
  if (facts) out.push(...configDrift(facts, { configPath, logDir }));
  return out;
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

function isFolder(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

