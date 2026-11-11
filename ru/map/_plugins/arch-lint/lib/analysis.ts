import { relative, sep } from "node:path";
import { minimatch } from "minimatch";
import { parseAbstractionInstance } from "../edlint/core/abstraction-instance/parse-abstraction-instance.ts";
import type { EvolutionConfig } from "../edlint/core/config/define-config.ts";
import type { DependencyParser } from "../edlint/core/dependencies-map/parse-dependencies-map.ts";
import type { DependenciesMap } from "../edlint/core/dependencies-map/types.ts";
import type { AugmentedDiagnostic } from "../edlint/core/rule/types.ts";
import { runRules } from "../edlint/core/run-rules.ts";
import type { Path, VfsFolder } from "../edlint/core/vfs/types.ts";
import { checkedDependencies } from "../edlint/graph/index.ts";

/** Прочитанный проект: корень, конфиг, файлы и разбор импортов, который помнит прочитанное. */
export interface Project {
  root: Path;
  config: EvolutionConfig;
  configPath: Path;
  vfs: VfsFolder;
  parser: DependencyParser;
}

/** Проект, разобранный целиком: импорты всех файлов и нарушения всех правил. */
export interface Analysis extends Project {
  dependencies: DependenciesMap;
  diagnostics: AugmentedDiagnostic[];
  ignored: (path: Path) => boolean;
}

/** Нарушение для списка и для агента: правило, строгость, текст, файл от корня и абсолютным путём. */
export interface Violation {
  rule: string;
  severity: "warn" | "error";
  message: string;
  /** Путь от корня проекта, через `/`. */
  path: string;
  /** Абсолютный путь — ссылкой на файл. */
  link: string;
}

export const toPosix = (root: Path, path: Path) => relative(root, path).split(sep).join("/");

/** Маски `ignores` конфига — от корня проекта. */
export function ignoredBy(config: EvolutionConfig, root: Path): (path: Path) => boolean {
  const masks = config.ignores ?? [];
  if (masks.length === 0) return () => false;
  return (path) => {
    const own = toPosix(root, path);
    return masks.some((mask) => minimatch(own, mask, { dot: true }));
  };
}

export async function analyze(project: Project): Promise<Analysis> {
  const ignored = ignoredBy(project.config, project.root);
  const dependencies = project.parser.parse(project.vfs);
  const instance = parseAbstractionInstance(project.config.root)(project.vfs);
  const diagnostics = await runRules({
    root: project.vfs,
    instance,
    dependenciesMap: checkedDependencies(dependencies, ignored),
  });
  return { ...project, dependencies, diagnostics, ignored };
}

/** Нарушения списком: сначала ошибки, внутри — по пути. Одинаковые (правило, файл, текст) — один раз. */
export function violationsOf(analysis: Pick<Analysis, "root" | "diagnostics">): Violation[] {
  const seen = new Set<string>();
  const out: Violation[] = [];
  for (const diagnostic of analysis.diagnostics) {
    if (diagnostic.rule.severity === "off") continue;
    const item: Violation = {
      rule: diagnostic.rule.name,
      severity: diagnostic.rule.severity,
      message: diagnostic.message,
      path: toPosix(analysis.root, diagnostic.location.path),
      link: diagnostic.location.path,
    };
    const key = `${item.rule}\0${item.path}\0${item.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out.toSorted(
    (a, b) =>
      (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1) || a.path.localeCompare(b.path) || a.message.localeCompare(b.message),
  );
}
