import { isFailure, loadConfig } from "../edlint/core/config/load.ts";
import { DependencyParser } from "../edlint/core/dependencies-map/parse-dependencies-map.ts";
import { listFiles } from "../edlint/core/vfs/list-files.ts";
import { buildVfs } from "../edlint/core/vfs/tree.ts";
import { graphRoot } from "../edlint/graph/index.ts";
import { analyze, violationsOf, type Violation } from "./analysis.ts";

export interface ValidateResult {
  ok: boolean;
  root: string;
  configPath: string;
  files: number;
  errors: number;
  warnings: number;
  violations: Violation[];
}

/** Нарушения внутри папки (от корня, через `/`); пусто — все. */
export const within = (violations: Violation[], path: string | undefined) => {
  const folder = (path ?? "").replace(/^\.?\/*/, "").replace(/\/+$/, "");
  return folder ? violations.filter((v) => v.path === folder || v.path.startsWith(`${folder}/`)) : violations;
};

/** Разовая проверка проекта: конфиг, файлы, импорты и правила — без вотчеров. Конфига нет — ошибка. */
export async function validateProject(cwd: string, { path }: { path?: string } = {}): Promise<ValidateResult> {
  const state = loadConfig(cwd);
  if (isFailure(state)) throw new Error(state.error);
  const root = graphRoot(state);
  const files = await listFiles(root);
  const vfs = buildVfs(root, files);
  const analysis = await analyze({ root, config: state.config, configPath: state.configPath, vfs, parser: new DependencyParser(root) });
  const violations = within(violationsOf(analysis), path);
  const errors = violations.filter((v) => v.severity === "error").length;
  return {
    ok: errors === 0,
    root,
    configPath: state.configPath,
    files: files.length,
    errors,
    warnings: violations.length - errors,
    violations,
  };
}

/** Нарушение строкой для терминала и лога. */
export const formatViolation = (v: Violation) =>
  `${v.severity === "error" ? "✗" : "!"} ${v.path}\n    ${v.rule}: ${v.message.replaceAll("\n", "\n    ")}`;
