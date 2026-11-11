import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, isAbsolute, resolve } from "node:path";
import { typescript } from "./typescript.ts";

const TS = new Set([".ts", ".tsx", ".mts", ".cts"]);
const TRIES = ["", ".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", "/index.ts", "/index.js"];

export interface LoadedModule {
  exports: Record<string, unknown>;
  /** Файлы TypeScript, прочитанные загрузкой: сам модуль и его относительные импорты. */
  files: string[];
}

/**
 * Загрузить модуль TypeScript без сборщика и без загрузчиков node: каждый `.ts` переводится
 * `transpileModule` в CommonJS и выполняется со своим `require`. Относительные импорты `.ts`
 * грузятся так же, остальное — обычным `require` от файла. Так `evo.config.ts` читается одинаково
 * в процессе плагина mapward, в терминале и в тестах. Кэша между загрузками нет: каждый вызов
 * читает файлы заново — правка конфига видна сразу.
 */
export function loadTsModule(file: string): LoadedModule {
  const ts = typescript();
  const cache = new Map<string, { exports: Record<string, unknown> }>();
  const files: string[] = [];

  const load = (path: string): Record<string, unknown> => {
    const known = cache.get(path);
    if (known) return known.exports;
    const module = { exports: {} as Record<string, unknown> };
    cache.set(path, module);
    files.push(path);
    const source = readFileSync(path, "utf8");
    const { outputText } = ts.transpileModule(source, {
      fileName: path,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
        jsx: ts.JsxEmit.ReactJSX,
        verbatimModuleSyntax: false,
        allowImportingTsExtensions: true,
      },
    });
    const nodeRequire = createRequire(path);
    const localRequire = (spec: string): unknown => {
      if (spec.startsWith(".") || isAbsolute(spec)) {
        const target = resolveFile(resolve(dirname(path), spec));
        if (target && TS.has(extname(target))) return load(target);
        return nodeRequire(target ?? spec);
      }
      return nodeRequire(spec);
    };
    // oxlint-disable-next-line no-new-func
    // Код — во вложенной функции: свои `const module` и `require` верхнего уровня у модуля ESM законны.
    const run = new Function(
      "exports",
      "require",
      "module",
      "__filename",
      "__dirname",
      `return (function () {
${outputText}
})();`,
    );
    run(module.exports, localRequire, module, path, dirname(path));
    return module.exports;
  };

  return { exports: load(resolve(file)), files };
}

function resolveFile(base: string): string | undefined {
  // `./x.js` в исходнике на TypeScript — это `./x.ts` рядом.
  const swapped = /\.[cm]?js$/.test(base) ? [base.replace(/\.([cm]?)js$/, ".$1ts")] : [];
  for (const candidate of [...TRIES.map((tail) => base + tail), ...swapped]) {
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    } catch {
      // нет такого
    }
  }
  return undefined;
}
