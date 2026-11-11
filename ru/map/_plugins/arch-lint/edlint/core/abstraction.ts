import { readFileSync } from "node:fs";
import type { Rule } from "./rule/types.ts";
import type { Path } from "./vfs/types.ts";

export type AbstractionName = string;
export type AbstractionMatcher = string;

export interface Abstraction {
  name: AbstractionName;
  children: Record<AbstractionMatcher, Abstraction>;
  rules: Rule[];
  fractal?: AbstractionName;
  fileTemplate?: (path: Path) => string;
  /**
   * Свои признаки абстракции для инструментов вокруг линтера; сам линтер их не читает. Понимает
   * arch-lint: `doc` — раздел доки (`путь/от/корня.md#раздел`), `kind` — `"module"` или `"group"`,
   * `level` — `"letter"`, `"word"` или `"sentence"` (цвет на холсте).
   */
  meta?: Record<string, unknown>;
}

export interface AbstractionOptions {
  name: string;
  children?: Record<string, Abstraction>;
  rules?: Rule[];
  fractal?: string;
  fileTemplate?: ((path: Path) => string) | string;
  fileTemplateUrl?: string;
  meta?: Record<string, unknown>;
}

export function abstraction(
  name: string,
  optionalConfig?: Omit<AbstractionOptions, "name">,
): Abstraction;
export function abstraction(config: AbstractionOptions): Abstraction;
export function abstraction(
  optionsOrName: AbstractionOptions | string,
  optionalConfig?: Omit<AbstractionOptions, "name">,
): Abstraction {
  const options: AbstractionOptions =
    typeof optionsOrName === "string" ? { ...optionalConfig, name: optionsOrName } : optionsOrName;
  return {
    name: options.name,
    children: options.children ?? {},
    rules: options.rules ?? [],
    fractal: options.fractal,
    fileTemplate: normalizeFileTemplate(options.fileTemplate, options.fileTemplateUrl),
    meta: options.meta,
  };
}

function normalizeFileTemplate(
  fileTemplate?: ((path: Path) => string) | string,
  fileTemplateUrl?: string,
): ((path: Path) => string) | undefined {
  if (fileTemplateUrl) return () => readFileSync(fileTemplateUrl, "utf-8");
  if (!fileTemplate) return undefined;
  if (typeof fileTemplate === "string") return () => fileTemplate;
  return fileTemplate;
}
