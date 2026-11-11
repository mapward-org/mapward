import type { Path } from "../vfs/types.ts";

export interface DependenciesMap {
  /** Файл → файлы, которые он импортирует. */
  dependencies: Record<Path, Set<Path>>;
  /** Файл → файлы, которые импортируют его. */
  dependencyFor: Record<Path, Set<Path>>;
}
