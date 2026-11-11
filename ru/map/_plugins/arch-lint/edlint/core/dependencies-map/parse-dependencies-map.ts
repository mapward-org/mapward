import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, join, sep } from "node:path";
import type * as TypeScript from "typescript";
import { typescript } from "../../kit/typescript.ts";
import { getFlattenFiles } from "../vfs/tree.ts";
import type { Path, VfsNode } from "../vfs/types.ts";
import type { DependenciesMap } from "./types.ts";

/** Импорты ищем только в коде: json, md и картинки импортов не дают. */
export const CODE_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);

export const isCode = (path: Path) => CODE_EXTENSIONS.has(extname(path)) && !path.endsWith(".d.ts");

/**
 * Разбор импортов с памятью между вызовами: долгоживущий процесс держит один на проект. Строки
 * импортов файла помнятся, пока у файла те же время и размер; куда они ведут — пока не поменялся
 * набор файлов (`forget`). Импорты ищет TypeScript (`preProcessFile`: `import`, `export … from`,
 * `import()`, `require`), резолвит — `resolveModuleName` с ближайшим к файлу `tsconfig.json`: в
 * монорепе у пакетов свои настройки, и без `moduleResolution: bundler` не резолвятся `exports`
 * пакетов рабочего пространства.
 */
export class DependencyParser {
  private readonly specifiers = new Map<Path, { stamp: string; list: string[] }>();
  private readonly resolved = new Map<string, Path | null>();
  private readonly configs = new Map<Path, Resolution>();

  private readonly root: Path;

  constructor(root: Path) {
    this.root = root;
  }

  /** Набор файлов поменялся: куда ведут импорты, надо считать заново. */
  forget(): void {
    this.resolved.clear();
    this.configs.clear();
  }

  parse(vfs: VfsNode, only?: (path: Path) => boolean): DependenciesMap {
    const map: DependenciesMap = { dependencies: {}, dependencyFor: {} };
    for (const file of getFlattenFiles(vfs)) {
      const deps = new Set<Path>();
      map.dependencies[file.path] = deps;
      if (!isCode(file.path) || (only && !only(file.path))) continue;
      for (const spec of this.specifiersOf(file.path)) {
        const target = this.resolve(spec, file.path);
        if (target) deps.add(target);
      }
    }
    for (const [file, deps] of Object.entries(map.dependencies)) {
      for (const dep of deps) (map.dependencyFor[dep] ??= new Set()).add(file);
    }
    return map;
  }

  private specifiersOf(file: Path): string[] {
    let stamp: string;
    try {
      const info = statSync(file);
      stamp = `${info.mtimeMs}:${info.size}`;
    } catch {
      return [];
    }
    const known = this.specifiers.get(file);
    if (known?.stamp === stamp) return known.list;
    let text = "";
    try {
      text = readFileSync(file, "utf8");
    } catch {
      return [];
    }
    const info = typescript().preProcessFile(text, true, true);
    const list = [...new Set(info.importedFiles.map((one) => one.fileName))];
    this.specifiers.set(file, { stamp, list });
    return list;
  }

  private resolve(spec: string, from: Path): Path | null {
    const config = this.configFor(dirname(from));
    const key = `${dirname(from)}\0${spec}`;
    if (this.resolved.has(key)) return this.resolved.get(key)!;
    const ts = typescript();
    const found = ts.resolveModuleName(spec, from, config.options, ts.sys, config.cache).resolvedModule;
    // Пакет рабочего пространства, найденный через node_modules, ведёт в свою папку в репозитории.
    const target = found ? workspacePath(found.resolvedFileName.replaceAll("/", sep), this.root) : null;
    this.resolved.set(key, target);
    return target;
  }

  /** Настройки ближайшего `tsconfig.json` от папки вверх до корня; нет его — разумные умолчания. */
  private configFor(dir: Path): Resolution {
    const known = this.configs.get(dir);
    if (known) return known;
    const ts = typescript();
    let found: Resolution;
    const candidate = join(dir, "tsconfig.json");
    if (ts.sys.fileExists(candidate)) {
      const parsed = ts.getParsedCommandLineOfConfigFile(candidate, {}, {
        ...ts.sys,
        onUnRecoverableConfigFileDiagnostic: () => {},
      });
      const options = withDefaults(ts, parsed?.options ?? {});
      found = { options, cache: ts.createModuleResolutionCache(dir, (name) => name, options) };
    } else {
      const parent = dirname(dir);
      const atRoot = dir === this.root || parent === dir || !(dir + sep).startsWith(this.root + sep);
      if (atRoot) {
        const options = withDefaults(ts, {});
        found = { options, cache: ts.createModuleResolutionCache(dir, (name) => name, options) };
      } else {
        found = this.configFor(parent);
      }
    }
    this.configs.set(dir, found);
    return found;
  }
}

type Resolution = { options: TypeScript.CompilerOptions; cache: TypeScript.ModuleResolutionCache };

/** Импорты резолвятся при любых настройках проекта: `.ts` в пути, js рядом с ts, json. */
function withDefaults(ts: typeof TypeScript, options: TypeScript.CompilerOptions): TypeScript.CompilerOptions {
  const resolution = options.moduleResolution ?? ts.ModuleResolutionKind.Bundler;
  return {
    ...options,
    moduleResolution: resolution,
    module:
      options.module ??
      (resolution === ts.ModuleResolutionKind.Bundler ? ts.ModuleKind.ESNext : options.module),
    allowJs: true,
    resolveJsonModule: true,
    allowImportingTsExtensions: true,
  };
}

/** Пакет рабочего пространства резолвится в node_modules — это ссылка на его папку в репозитории. */
export function workspacePath(dep: Path, rootPath: Path): Path {
  if (!dep.split(sep).includes("node_modules")) return dep;
  try {
    const real = realpathSync.native(dep);
    return real.startsWith(rootPath + sep) && !real.split(sep).includes("node_modules") ? real : dep;
  } catch {
    return dep;
  }
}

/** Разовый разбор — без памяти между вызовами. */
export function parseDependenciesMap(vfs: VfsNode, root: Path = vfs.path): DependenciesMap {
  return new DependencyParser(root).parse(vfs);
}
