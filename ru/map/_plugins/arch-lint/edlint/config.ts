// Всё, что нужно `evo.config.ts`: абстракции, правила и готовые правила. Без зависимостей от npm —
// конфиг грузится и там, где пакетов плагина нет на пути.
export { abstraction, type Abstraction, type AbstractionOptions } from "./core/abstraction.ts";
export { defineConfig, type EvolutionConfig } from "./core/config/define-config.ts";
export { rule } from "./core/rule/rule.ts";
export type { Diagnostic, Rule, RuleContext, RuleOptions, Severity } from "./core/rule/types.ts";
export { getAbstractionInstanceLabel } from "./core/abstraction-instance/get-abstraction-instance-label.ts";
export type { AbstractionInstance } from "./core/abstraction-instance/types.ts";
export type { DependenciesMap } from "./core/dependencies-map/types.ts";
export { getFlattenFiles, getNodesRecord } from "./core/vfs/tree.ts";
export type { Path, VfsFile, VfsFolder, VfsNode } from "./core/vfs/types.ts";
export {
  allowedDependencies,
  dependenciesDirection,
  isolated,
  noUnabstractionFiles,
  off,
  publicAbstraction,
  requiredChildren,
  restrictCrossImports,
  warn,
} from "./core/rules/index.ts";
