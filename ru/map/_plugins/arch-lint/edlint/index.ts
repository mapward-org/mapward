export * from "./config.ts";
export { parseAbstractionInstance } from "./core/abstraction-instance/parse-abstraction-instance.ts";
export {
  CONFIG_FILES,
  findConfig,
  isFailure,
  loadConfig,
  watchConfig,
  type ConfigFailure,
  type ConfigResult,
  type ConfigState,
} from "./core/config/load.ts";
export { configErrors } from "./core/config/schema.ts";
export {
  CODE_EXTENSIONS,
  DependencyParser,
  isCode,
  parseDependenciesMap,
} from "./core/dependencies-map/parse-dependencies-map.ts";
export type { AugmentedDiagnostic } from "./core/rule/types.ts";
export { runRules } from "./core/run-rules.ts";
export { listFiles } from "./core/vfs/list-files.ts";
export { buildVfs, createVfsRoot } from "./core/vfs/tree.ts";
export type { VfsEvents } from "./core/vfs/types.ts";
export { watchFs } from "./core/vfs/watch-fs.ts";
export { useModulesFrom } from "./kit/typescript.ts";
